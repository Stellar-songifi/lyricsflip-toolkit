#![no_std]

//! Escrow for head-to-head (PvP) matches whose result is decided off-chain.
//!
//! One pot exists per match, keyed by the game server's session UUID (as its
//! 16 raw bytes). Both players stake an equal amount, and a single `resolver`
//! account held by the game server later pays the pot to the winner or
//! refunds it.
//!
//! The resolver can pick a winner but can only pay a player who already
//! staked into that specific pot, and `refund` only ever returns each stake
//! to whoever deposited it. A compromised resolver key can choose the wrong
//! one of the two players but can't drain the contract or redirect funds to
//! an arbitrary address.
//!
//! That defence is against the resolver only, not the admin: see
//! `docs/threat-model.md`.

use soroban_sdk::{
    contract, contracterror, contractevent, contractimpl, contracttype, symbol_short, token,
    Address, BytesN, Env, Vec,
};

/// Ledgers per day at ~5 seconds per ledger.
pub const DAY_IN_LEDGERS: u32 = 17_280;
/// Shortest allowed pot timeout: ~5 minutes.
pub const MIN_TIMEOUT_LEDGERS: u32 = 60;
/// Longest allowed pot timeout: ~30 days.
pub const MAX_TIMEOUT_LEDGERS: u32 = 30 * DAY_IN_LEDGERS;
/// Storage lifetime to extend pots and the instance to on every access.
/// Longer than the longest timeout, so a pot stays live until its players
/// can reclaim it.
pub const TTL_EXTEND_TO: u32 = 45 * DAY_IN_LEDGERS;
/// Extend whenever remaining lifetime drops below this.
pub const TTL_THRESHOLD: u32 = TTL_EXTEND_TO - DAY_IN_LEDGERS;
/// Highest platform fee `set_fee` accepts: 1,000 basis points = 10% of a pot.
pub const MAX_FEE_BPS: u32 = 1_000;
/// Basis points in 100%.
pub const BPS_DENOMINATOR: i128 = 10_000;
/// Largest stake `open_pot` accepts, so that doubling it into the pot total
/// can never overflow an `i128`.
pub const MAX_STAKE_AMOUNT: i128 = i128::MAX / 2;
/// Most tokens the allowlist can hold. It lives in instance storage, which
/// every call loads, so it has to stay small.
pub const MAX_ALLOWED_TOKENS: u32 = 20;
/// Version written to each pot's stored fee-terms snapshot (`PotTerms`).
pub const POT_TERMS_VERSION: u32 = 1;

#[contracttype]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum PotStatus {
    Open = 0,
    Staked = 1,
    Resolved = 2,
    Refunded = 3,
}

#[contracttype]
#[derive(Clone, Debug)]
pub struct Pot {
    pub session_id: BytesN<16>,
    pub player_a: Address,
    pub player_b: Address,
    /// The token both players stake and are paid in, fixed by `open_pot`.
    pub token: Address,
    pub stake_amount: i128,
    pub player_a_staked: bool,
    pub player_b_staked: bool,
    pub status: PotStatus,
    /// Ledger sequence after which the pot has timed out: no more stakes are
    /// accepted, and each player may reclaim their own stake with
    /// `claim_refund` without the resolver.
    pub deadline_ledger: u32,
}

/// Fee terms captured when a pot opens, so a later `set_fee` cannot change
/// what that pot pays out.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PotTerms {
    /// `POT_TERMS_VERSION` for snapshotted terms; `0` for a legacy pot that
    /// was opened before snapshots existed and falls back to current config.
    pub version: u32,
    pub fee_bps: u32,
    pub fee_recipient: Option<Address>,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Config {
    /// Controls the contract's settings and code. Ideally a multisig.
    pub admin: Address,
    /// The only address allowed to open, resolve or refund pots.
    pub resolver: Address,
    /// Tokens `open_pot` accepts, each a Soroban token or a classic asset's
    /// SAC.
    pub tokens: Vec<Address>,
    /// Platform fee taken from each resolved pot, in basis points. 0 (the
    /// default) pays the winner the whole pot.
    pub fee_bps: u32,
    /// Receives the platform fee; `None` while `fee_bps` is 0.
    pub fee_recipient: Option<Address>,
}

#[contracttype]
#[derive(Clone)]
pub enum DataKey {
    Admin,
    Resolver,
    /// The allowlist of stake tokens (`allow_token` / `disallow_token`).
    Tokens,
    Pot(BytesN<16>),
    /// Admin candidate set by `propose_admin`, waiting for `accept_admin`.
    PendingAdmin,
    /// Platform fee in basis points (`set_fee`). Absent means 0.
    FeeBps,
    /// Receives the platform fee (`set_fee`).
    FeeRecipient,
    /// Set while the admin has paused new matches (`pause`).
    Paused,
    /// Versioned fee terms snapshot for a pot, written by `open_pot`.
    PotTerms(BytesN<16>),
}

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum Error {
    // 1 was `AlreadyInitialized`, from the removed `initialize` entry point.
    NotInitialized = 2,
    // 3 was `NotAuthorized`; authorisation failures now come from `require_auth`.
    PotAlreadyExists = 4,
    PotNotFound = 5,
    PotNotOpen = 6,
    PotNotStaked = 7,
    NotAPlayerInPot = 8,
    AlreadyStaked = 9,
    InvalidStakeAmount = 10,
    InvalidWinner = 11,
    SamePlayer = 12,
    InvalidTimeout = 13,
    DeadlinePassed = 14,
    DeadlineNotReached = 15,
    NothingToClaim = 16,
    // 17 is `Paused` (#73).
    /// `accept_admin` was called with no proposal pending.
    NoPendingAdmin = 18,
    /// `set_fee` above `MAX_FEE_BPS`, or a nonzero fee with no recipient.
    InvalidFee = 19,
    /// `open_pot` and `stake` are refused while the admin has paused the contract.
    Paused = 17,
    /// `open_pot` named a token that isn't on the allowlist.
    TokenNotAllowed = 20,
    /// `allow_token` when the allowlist already holds `MAX_ALLOWED_TOKENS`.
    TooManyTokens = 21,
    /// `open_pot` when `current ledger + timeout_ledgers` exceeds `u32::MAX`.
    DeadlineOverflow = 22,
}

/// Published by `open_pot`.
#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PotOpened {
    #[topic]
    pub session_id: BytesN<16>,
    pub player_a: Address,
    pub player_b: Address,
    pub token: Address,
    pub stake_amount: i128,
    pub deadline_ledger: u32,
}

/// Published by `stake`.
///
/// `stake_amount` is included so an indexer can reconstruct the flow from the
/// event alone, without reading the `Pot` struct (mirrors `Claimed.amount`).
#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Staked {
    #[topic]
    pub session_id: BytesN<16>,
    pub player: Address,
    pub stake_amount: i128,
}

/// Published by `resolve`. `payout` went to the winner and `fee` to
/// `fee_recipient`; together they are exactly the pot (`2 × stake_amount`).
#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Resolved {
    #[topic]
    pub session_id: BytesN<16>,
    pub winner: Address,
    pub payout: i128,
    pub fee: i128,
    pub fee_recipient: Option<Address>,
}

/// Published by `propose_admin`. Authority does not move until `accept_admin`.
#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AdminProposed {
    pub current_admin: Address,
    pub proposed_admin: Address,
}

/// Published by `set_fee`.
#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct FeeChanged {
    pub fee_bps: u32,
    pub fee_recipient: Option<Address>,
}

/// Published by `refund`.
///
/// Carries the amount actually returned per player. A player who never staked
/// gets nothing, so their field is `0` — the event alone is enough to
/// reconstruct the refund for an indexer.
#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Refunded {
    #[topic]
    pub session_id: BytesN<16>,
    pub player_a_amount: i128,
    pub player_b_amount: i128,
}

/// Published by `claim_refund`.
#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Claimed {
    #[topic]
    pub session_id: BytesN<16>,
    pub player: Address,
    pub amount: i128,
}

/// Published by `set_resolver` and `accept_admin`.
#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RoleChanged {
    #[topic]
    pub role: soroban_sdk::Symbol,
    pub address: Address,
}

/// Published by `allow_token`.
#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct TokenAllowed {
    pub token: Address,
}

/// Published by `disallow_token`.
#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct TokenDisallowed {
    pub token: Address,
}

/// Published by `pause`: no new pots or stakes until `unpause`.
#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Paused {
    pub admin: Address,
}

/// Published by `unpause`.
#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Unpaused {
    pub admin: Address,
}

/// Published by `upgrade` with the hash of the Wasm now running.
#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Upgraded {
    pub new_wasm_hash: BytesN<32>,
}

#[contract]
pub struct PvpEscrow;

#[contractimpl]
impl PvpEscrow {
    /// Sets the admin, resolver and first allowed stake token.
    ///
    /// Runs atomically as part of deployment (`stellar contract deploy
    /// --wasm ... -- --admin ... --resolver ... --token ...`), so there is no
    /// window between deploy and setup in which someone else could configure
    /// the contract. There is no separate `initialize` entry point, so this
    /// can never run a second time.
    pub fn __constructor(env: Env, admin: Address, resolver: Address, token: Address) {
        admin.require_auth();

        env.storage().instance().set(&DataKey::Admin, &admin);
        env.storage().instance().set(&DataKey::Resolver, &resolver);
        env.storage()
            .instance()
            .set(&DataKey::Tokens, &Vec::from_array(&env, [token]));
        Self::extend_instance(&env);
    }

    /// Rotates the resolver key. Admin only.
    pub fn set_resolver(env: Env, resolver: Address) -> Result<(), Error> {
        Self::require_admin(&env)?;
        env.storage().instance().set(&DataKey::Resolver, &resolver);
        RoleChanged {
            role: symbol_short!("resolver"),
            address: resolver,
        }
        .publish(&env);
        Ok(())
    }

    /// First step of an admin hand-over (for example to a multisig): records
    /// `new_admin` as the candidate. The current admin keeps full authority
    /// until the candidate calls `accept_admin`, so a mistyped address can't
    /// lock the real admin out. Proposing again replaces the candidate.
    /// Admin only.
    pub fn propose_admin(env: Env, new_admin: Address) -> Result<(), Error> {
        let current_admin = Self::require_admin(&env)?;
        env.storage()
            .instance()
            .set(&DataKey::PendingAdmin, &new_admin);
        AdminProposed {
            current_admin,
            proposed_admin: new_admin,
        }
        .publish(&env);
        Ok(())
    }

    /// Second step: the proposed admin proves control of their address and
    /// becomes the admin. Requires the candidate's own signature.
    pub fn accept_admin(env: Env) -> Result<(), Error> {
        Self::extend_instance(&env);
        let candidate: Address = env
            .storage()
            .instance()
            .get(&DataKey::PendingAdmin)
            .ok_or(Error::NoPendingAdmin)?;
        candidate.require_auth();
        env.storage().instance().set(&DataKey::Admin, &candidate);
        env.storage().instance().remove(&DataKey::PendingAdmin);
        RoleChanged {
            role: symbol_short!("admin"),
            address: candidate,
        }
        .publish(&env);
        Ok(())
    }

    /// The admin candidate waiting for `accept_admin`, if any.
    pub fn pending_admin(env: Env) -> Option<Address> {
        env.storage().instance().get(&DataKey::PendingAdmin)
    }

    /// Sets the platform fee taken from each resolved pot. `fee_bps` is capped
    /// at `MAX_FEE_BPS` (10%); a nonzero fee needs a recipient. `fee_bps = 0`
    /// turns the fee off and the winner gets the whole pot. Admin only.
    pub fn set_fee(env: Env, fee_bps: u32, fee_recipient: Option<Address>) -> Result<(), Error> {
        Self::require_admin(&env)?;
        if fee_bps > MAX_FEE_BPS || (fee_bps > 0 && fee_recipient.is_none()) {
            return Err(Error::InvalidFee);
        }
        let storage = env.storage().instance();
        if fee_bps == 0 {
            storage.remove(&DataKey::FeeBps);
            storage.remove(&DataKey::FeeRecipient);
        } else {
            storage.set(&DataKey::FeeBps, &fee_bps);
            storage.set(&DataKey::FeeRecipient, &fee_recipient);
        }
        FeeChanged {
            fee_bps,
            fee_recipient: if fee_bps == 0 { None } else { fee_recipient },
        }
        .publish(&env);
        Ok(())
    }

    /// Adds `token` to the allowlist, so new pots can be opened in it. Only
    /// allow tokens you trust: see `docs/threat-model.md`. Allowing a token
    /// twice changes nothing. Admin only.
    pub fn allow_token(env: Env, token: Address) -> Result<(), Error> {
        Self::require_admin(&env)?;
        let mut tokens = Self::tokens(&env)?;
        if tokens.contains(&token) {
            return Ok(());
        }
        if tokens.len() >= MAX_ALLOWED_TOKENS {
            return Err(Error::TooManyTokens);
        }
        tokens.push_back(token.clone());
        env.storage().instance().set(&DataKey::Tokens, &tokens);
        TokenAllowed { token }.publish(&env);
        Ok(())
    }

    /// Removes `token` from the allowlist: `open_pot` refuses it from now on.
    /// Pots already opened in it keep it, and can still be staked, resolved,
    /// refunded and reclaimed. Removing a token that isn't listed changes
    /// nothing. Admin only.
    pub fn disallow_token(env: Env, token: Address) -> Result<(), Error> {
        Self::require_admin(&env)?;
        let mut tokens = Self::tokens(&env)?;
        let Some(index) = tokens.first_index_of(&token) else {
            return Ok(());
        };
        tokens.remove(index);
        env.storage().instance().set(&DataKey::Tokens, &tokens);
        TokenDisallowed { token }.publish(&env);
        Ok(())
    }

    /// Stops new matches: `open_pot` and `stake` fail with `Error::Paused`
    /// until `unpause`. `resolve`, `refund` and `claim_refund` keep working, so
    /// pots already open can still be settled or returned. Admin only.
    pub fn pause(env: Env) -> Result<(), Error> {
        let admin = Self::require_admin(&env)?;
        env.storage().instance().set(&DataKey::Paused, &true);
        Paused { admin }.publish(&env);
        Ok(())
    }

    /// Lifts `pause`. Admin only.
    pub fn unpause(env: Env) -> Result<(), Error> {
        let admin = Self::require_admin(&env)?;
        env.storage().instance().remove(&DataKey::Paused);
        Unpaused { admin }.publish(&env);
        Ok(())
    }

    /// True while new pots and stakes are refused.
    pub fn is_paused(env: Env) -> bool {
        Self::paused(&env)
    }

    /// Replaces this contract's code with already-uploaded Wasm
    /// (`stellar contract upload`), keeping its address, storage and balance.
    /// Admin only. Only storage-compatible changes may ship this way: see
    /// `docs/upgrade.md`.
    pub fn upgrade(env: Env, new_wasm_hash: BytesN<32>) -> Result<(), Error> {
        Self::require_admin(&env)?;
        env.deployer()
            .update_current_contract_wasm(new_wasm_hash.clone());
        Upgraded { new_wasm_hash }.publish(&env);
        Ok(())
    }

    /// Opens a pot for a match. Called by the game server after both players
    /// have agreed to an equal stake; no funds move yet. `token` must be on
    /// the allowlist, and `stake_amount` between 1 and `MAX_STAKE_AMOUNT`.
    /// After `timeout_ledgers` ledgers the pot times out (see `claim_refund`).
    pub fn open_pot(
        env: Env,
        session_id: BytesN<16>,
        player_a: Address,
        player_b: Address,
        token: Address,
        stake_amount: i128,
        timeout_ledgers: u32,
    ) -> Result<(), Error> {
        Self::require_resolver(&env)?;
        Self::require_not_paused(&env)?;

        if !(MIN_TIMEOUT_LEDGERS..=MAX_TIMEOUT_LEDGERS).contains(&timeout_ledgers) {
            return Err(Error::InvalidTimeout);
        }
        // A valid timeout can still have no representable deadline near the
        // ledger sequence boundary. Refuse before storing or publishing.
        let deadline_ledger = env
            .ledger()
            .sequence()
            .checked_add(timeout_ledgers)
            .ok_or(Error::DeadlineOverflow)?;

        if stake_amount <= 0 || stake_amount > MAX_STAKE_AMOUNT {
            return Err(Error::InvalidStakeAmount);
        }
        if player_a == player_b {
            return Err(Error::SamePlayer);
        }
        if !Self::tokens(&env)?.contains(&token) {
            return Err(Error::TokenNotAllowed);
        }
        if env
            .storage()
            .persistent()
            .has(&DataKey::Pot(session_id.clone()))
        {
            return Err(Error::PotAlreadyExists);
        }

        let pot = Pot {
            session_id: session_id.clone(),
            player_a,
            player_b,
            token,
            stake_amount,
            player_a_staked: false,
            player_b_staked: false,
            status: PotStatus::Open,
            deadline_ledger,
        };
        let (fee_bps, fee_recipient) = Self::fee(&env);
        let terms = PotTerms {
            version: POT_TERMS_VERSION,
            fee_bps,
            fee_recipient: if fee_bps == 0 { None } else { fee_recipient },
        };
        PotOpened {
            session_id: session_id.clone(),
            player_a: pot.player_a.clone(),
            player_b: pot.player_b.clone(),
            token: pot.token.clone(),
            stake_amount,
            deadline_ledger: pot.deadline_ledger,
        }
        .publish(&env);

        Self::save_pot(&env, &session_id, &pot);
        Self::save_pot_terms(&env, &session_id, &terms);
        Ok(())
    }

    /// Transfers `stake_amount` from `player` into the contract. Once both
    /// players have staked, the pot moves to `Staked`.
    pub fn stake(env: Env, session_id: BytesN<16>, player: Address) -> Result<(), Error> {
        player.require_auth();
        Self::require_not_paused(&env)?;

        let mut pot = Self::load_pot(&env, &session_id)?;
        if pot.status != PotStatus::Open {
            return Err(Error::PotNotOpen);
        }
        if env.ledger().sequence() > pot.deadline_ledger {
            return Err(Error::DeadlinePassed);
        }

        let is_a = player == pot.player_a;
        let is_b = player == pot.player_b;
        if !is_a && !is_b {
            return Err(Error::NotAPlayerInPot);
        }
        if (is_a && pot.player_a_staked) || (is_b && pot.player_b_staked) {
            return Err(Error::AlreadyStaked);
        }

        let token_client = token::Client::new(&env, &pot.token);
        token_client.transfer(&player, env.current_contract_address(), &pot.stake_amount);

        if is_a {
            pot.player_a_staked = true;
        } else {
            pot.player_b_staked = true;
        }
        if pot.player_a_staked && pot.player_b_staked {
            pot.status = PotStatus::Staked;
        }
        Staked {
            session_id: session_id.clone(),
            player,
            stake_amount: pot.stake_amount,
        }
        .publish(&env);

        Self::save_pot(&env, &session_id, &pot);
        Ok(())
    }

    /// Pays the full pot to `winner`. `winner` must be one of the two
    /// players already staked into this pot — the resolver cannot redirect
    /// funds anywhere else.
    pub fn resolve(env: Env, session_id: BytesN<16>, winner: Address) -> Result<(), Error> {
        Self::require_resolver(&env)?;

        let mut pot = Self::load_pot(&env, &session_id)?;
        // The flags are checked as well as the status: after the deadline a
        // player may have reclaimed their stake with `claim_refund`, which
        // clears their flag while the status can still read `Staked`.
        if pot.status != PotStatus::Staked || !pot.player_a_staked || !pot.player_b_staked {
            return Err(Error::PotNotStaked);
        }
        if winner != pot.player_a && winner != pot.player_b {
            return Err(Error::InvalidWinner);
        }

        let token_client = token::Client::new(&env, &pot.token);
        let contract_address = env.current_contract_address();
        let pot_total = pot
            .stake_amount
            .checked_mul(2)
            .ok_or(Error::InvalidStakeAmount)?;
        let terms = Self::effective_pot_terms(&env, &session_id)?;
        let fee_bps = terms.fee_bps;
        let fee_recipient = terms.fee_recipient;
        // Floor division: any remainder goes to the winner, so payout + fee is
        // exactly pot_total and nothing is left in the contract.
        let fee = match fee_recipient {
            Some(_) if fee_bps > 0 => Self::fee_on(pot_total, fee_bps)?,
            _ => 0,
        };
        let payout = pot_total - fee;
        token_client.transfer(&contract_address, &winner, &payout);
        if fee > 0 {
            if let Some(recipient) = &fee_recipient {
                token_client.transfer(&contract_address, recipient, &fee);
            }
        }

        pot.status = PotStatus::Resolved;
        Resolved {
            session_id: session_id.clone(),
            winner,
            payout,
            fee,
            fee_recipient: if fee > 0 { fee_recipient } else { None },
        }
        .publish(&env);
        Self::save_pot(&env, &session_id, &pot);
        Ok(())
    }

    /// Returns each player's own stake to them. Only refunds stakes that
    /// were actually deposited — a player who never staked gets nothing.
    pub fn refund(env: Env, session_id: BytesN<16>) -> Result<(), Error> {
        Self::require_resolver(&env)?;

        let mut pot = Self::load_pot(&env, &session_id)?;
        if pot.status != PotStatus::Open && pot.status != PotStatus::Staked {
            return Err(Error::PotNotOpen);
        }

        let token_client = token::Client::new(&env, &pot.token);
        let contract_address = env.current_contract_address();

        let mut player_a_amount: i128 = 0;
        let mut player_b_amount: i128 = 0;

        if pot.player_a_staked {
            token_client.transfer(&contract_address, &pot.player_a, &pot.stake_amount);
            pot.player_a_staked = false;
            player_a_amount = pot.stake_amount;
        }
        if pot.player_b_staked {
            token_client.transfer(&contract_address, &pot.player_b, &pot.stake_amount);
            pot.player_b_staked = false;
            player_b_amount = pot.stake_amount;
        }

        pot.status = PotStatus::Refunded;
        Refunded {
            session_id: session_id.clone(),
            player_a_amount,
            player_b_amount,
        }
        .publish(&env);
        Self::save_pot(&env, &session_id, &pot);
        Ok(())
    }

    /// Lets a player reclaim their own stake once the pot's deadline has
    /// passed without a `resolve` or `refund`. This is the players' escape
    /// hatch if the game server disappears: funds can't be locked forever.
    ///
    /// Only `player`'s own stake moves, and only to `player`. Once either
    /// player has claimed, the pot no longer holds both stakes, so `resolve`
    /// is refused for good.
    pub fn claim_refund(env: Env, session_id: BytesN<16>, player: Address) -> Result<i128, Error> {
        player.require_auth();

        let mut pot = Self::load_pot(&env, &session_id)?;
        if pot.status != PotStatus::Open && pot.status != PotStatus::Staked {
            return Err(Error::PotNotOpen);
        }
        if env.ledger().sequence() <= pot.deadline_ledger {
            return Err(Error::DeadlineNotReached);
        }

        let is_a = player == pot.player_a;
        let is_b = player == pot.player_b;
        if !is_a && !is_b {
            return Err(Error::NotAPlayerInPot);
        }
        if (is_a && !pot.player_a_staked) || (is_b && !pot.player_b_staked) {
            return Err(Error::NothingToClaim);
        }

        token::Client::new(&env, &pot.token).transfer(
            &env.current_contract_address(),
            &player,
            &pot.stake_amount,
        );

        if is_a {
            pot.player_a_staked = false;
        } else {
            pot.player_b_staked = false;
        }
        if !pot.player_a_staked && !pot.player_b_staked {
            pot.status = PotStatus::Refunded;
        }
        Claimed {
            session_id: session_id.clone(),
            player,
            amount: pot.stake_amount,
        }
        .publish(&env);

        Self::save_pot(&env, &session_id, &pot);
        Ok(pot.stake_amount)
    }

    /// Reads a pot. The game server uses this to reconcile its database
    /// against the chain after an ambiguous submission.
    pub fn get_pot(env: Env, session_id: BytesN<16>) -> Result<Pot, Error> {
        Self::load_pot(&env, &session_id)
    }

    /// Reads the fee terms that apply to a pot. New pots return the snapshot
    /// captured by `open_pot`; legacy pots without a snapshot return version 0
    /// with the current configuration, which is the fallback `resolve` uses.
    pub fn get_pot_terms(env: Env, session_id: BytesN<16>) -> Result<PotTerms, Error> {
        Self::load_pot(&env, &session_id)?;
        Self::effective_pot_terms(&env, &session_id)
    }

    /// Reads the contract configuration, so an operator can check a
    /// deployment against what the game server expects.
    pub fn get_config(env: Env) -> Result<Config, Error> {
        let storage = env.storage().instance();
        Ok(Config {
            admin: storage.get(&DataKey::Admin).ok_or(Error::NotInitialized)?,
            resolver: storage
                .get(&DataKey::Resolver)
                .ok_or(Error::NotInitialized)?,
            tokens: Self::tokens(&env)?,
            fee_bps: storage.get(&DataKey::FeeBps).unwrap_or(0),
            fee_recipient: storage.get(&DataKey::FeeRecipient).unwrap_or(None),
        })
    }
}

impl PvpEscrow {
    /// Requires the stored admin's authorisation and returns the admin.
    fn require_admin(env: &Env) -> Result<Address, Error> {
        Self::extend_instance(env);
        let admin: Address = env
            .storage()
            .instance()
            .get(&DataKey::Admin)
            .ok_or(Error::NotInitialized)?;
        admin.require_auth();
        Ok(admin)
    }

    fn paused(env: &Env) -> bool {
        env.storage()
            .instance()
            .get(&DataKey::Paused)
            .unwrap_or(false)
    }

    fn require_not_paused(env: &Env) -> Result<(), Error> {
        if Self::paused(env) {
            return Err(Error::Paused);
        }
        Ok(())
    }

    /// Requires the stored resolver's authorisation. The resolver is never
    /// taken from arguments, so a caller can't name themselves as resolver.
    fn require_resolver(env: &Env) -> Result<(), Error> {
        Self::extend_instance(env);
        let resolver: Address = env
            .storage()
            .instance()
            .get(&DataKey::Resolver)
            .ok_or(Error::NotInitialized)?;
        resolver.require_auth();
        Ok(())
    }

    /// `floor(amount * fee_bps / BPS_DENOMINATOR)` using quotient and remainder,
    /// so the intermediate product never exceeds `i128` even when the pot is
    /// near `MAX_STAKE_AMOUNT`.
    fn fee_on(amount: i128, fee_bps: u32) -> Result<i128, Error> {
        let bps = fee_bps as i128;
        let quotient = amount / BPS_DENOMINATOR;
        let remainder = amount % BPS_DENOMINATOR;
        let whole = quotient.checked_mul(bps).ok_or(Error::InvalidStakeAmount)?;
        let part = remainder
            .checked_mul(bps)
            .ok_or(Error::InvalidStakeAmount)?
            / BPS_DENOMINATOR;
        whole.checked_add(part).ok_or(Error::InvalidStakeAmount)
    }

    /// The configured fee, `(0, None)` unless `set_fee` turned it on.
    fn fee(env: &Env) -> (u32, Option<Address>) {
        let storage = env.storage().instance();
        (
            storage.get(&DataKey::FeeBps).unwrap_or(0),
            storage.get(&DataKey::FeeRecipient).unwrap_or(None),
        )
    }

    /// The stake token allowlist.
    fn tokens(env: &Env) -> Result<Vec<Address>, Error> {
        env.storage()
            .instance()
            .get(&DataKey::Tokens)
            .ok_or(Error::NotInitialized)
    }

    /// True when the ledger sequence can represent the full TTL window.
    /// Near `u32::MAX` the host refuses an extending TTL that would overflow,
    /// so extensions are skipped rather than aborting the call.
    fn ttl_fits(env: &Env) -> bool {
        env.ledger().sequence().checked_add(TTL_EXTEND_TO).is_some()
    }

    fn load_pot(env: &Env, session_id: &BytesN<16>) -> Result<Pot, Error> {
        Self::extend_instance(env);
        let key = DataKey::Pot(session_id.clone());
        let pot = env
            .storage()
            .persistent()
            .get(&key)
            .ok_or(Error::PotNotFound)?;
        if Self::ttl_fits(env) {
            env.storage()
                .persistent()
                .extend_ttl(&key, TTL_THRESHOLD, TTL_EXTEND_TO);
        }
        Ok(pot)
    }

    fn save_pot(env: &Env, session_id: &BytesN<16>, pot: &Pot) {
        let key = DataKey::Pot(session_id.clone());
        env.storage().persistent().set(&key, pot);
        if Self::ttl_fits(env) {
            env.storage()
                .persistent()
                .extend_ttl(&key, TTL_THRESHOLD, TTL_EXTEND_TO);
        }
    }

    fn save_pot_terms(env: &Env, session_id: &BytesN<16>, terms: &PotTerms) {
        let key = DataKey::PotTerms(session_id.clone());
        env.storage().persistent().set(&key, terms);
        if Self::ttl_fits(env) {
            env.storage()
                .persistent()
                .extend_ttl(&key, TTL_THRESHOLD, TTL_EXTEND_TO);
        }
    }

    /// The terms stored for a pot, or the legacy fallback (version 0 with the
    /// current configuration) for pots opened before snapshots existed.
    fn effective_pot_terms(env: &Env, session_id: &BytesN<16>) -> Result<PotTerms, Error> {
        let key = DataKey::PotTerms(session_id.clone());
        if let Some(terms) = env.storage().persistent().get(&key) {
            if Self::ttl_fits(env) {
                env.storage()
                    .persistent()
                    .extend_ttl(&key, TTL_THRESHOLD, TTL_EXTEND_TO);
            }
            return Ok(terms);
        }
        let (fee_bps, fee_recipient) = Self::fee(env);
        Ok(PotTerms {
            version: 0,
            fee_bps,
            fee_recipient: if fee_bps == 0 { None } else { fee_recipient },
        })
    }

    fn extend_instance(env: &Env) {
        if Self::ttl_fits(env) {
            env.storage()
                .instance()
                .extend_ttl(TTL_THRESHOLD, TTL_EXTEND_TO);
        }
    }
}

mod cost;
mod proptest_model;
mod test;
