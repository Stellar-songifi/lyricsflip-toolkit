#![cfg(test)]

use super::*;
use num_bigint::BigInt;
use soroban_sdk::testutils::{Address as _, Ledger as _};
use soroban_sdk::vec;
use std::string::ToString;

const STAKE: i128 = 500;
const START_BALANCE: i128 = 1_000;
const TIMEOUT: u32 = 1_000;

struct Setup<'a> {
    env: Env,
    admin: Address,
    resolver: Address,
    player_a: Address,
    player_b: Address,
    token: token::Client<'a>,
    escrow: PvpEscrowClient<'a>,
    session_id: BytesN<16>,
}

impl Setup<'_> {
    /// A deployed escrow with two funded players and every auth mocked.
    fn new() -> Self {
        Self::new_with(|_| {})
    }

    /// A deployment at `sequence` with small TTL windows so entries can exist
    /// near the `u32` ledger boundary. Uses a placeholder token address because
    /// `open_pot` never calls the token contract, and the asset contract itself
    /// extends TTL with its own fixed window that cannot fit near `u32::MAX`.
    fn new_at_ledger(sequence: u32) -> Self {
        let env = Env::default();
        env.ledger().set_min_temp_entry_ttl(1);
        env.ledger().set_min_persistent_entry_ttl(1);
        env.ledger().set_max_entry_ttl(2);
        env.ledger().set_sequence_number(sequence);
        env.mock_all_auths();

        let admin = Address::generate(&env);
        let resolver = Address::generate(&env);
        let player_a = Address::generate(&env);
        let player_b = Address::generate(&env);
        let token_address = Address::generate(&env);
        let contract_id = env.register(PvpEscrow, (&admin, &resolver, &token_address));

        Setup {
            token: token::Client::new(&env, &token_address),
            escrow: PvpEscrowClient::new(&env, &contract_id),
            session_id: BytesN::from_array(&env, &[7u8; 16]),
            env,
            admin,
            resolver,
            player_a,
            player_b,
        }
    }

    fn new_with(configure: impl FnOnce(&Env)) -> Self {
        let env = Env::default();
        configure(&env);
        env.mock_all_auths();

        let admin = Address::generate(&env);
        let resolver = Address::generate(&env);
        let player_a = Address::generate(&env);
        let player_b = Address::generate(&env);

        let sac = env.register_stellar_asset_contract_v2(admin.clone());
        let token_admin = token::StellarAssetClient::new(&env, &sac.address());
        token_admin.mint(&player_a, &START_BALANCE);
        token_admin.mint(&player_b, &START_BALANCE);

        let contract_id = env.register(PvpEscrow, (&admin, &resolver, &sac.address()));

        Setup {
            token: token::Client::new(&env, &sac.address()),
            escrow: PvpEscrowClient::new(&env, &contract_id),
            session_id: BytesN::from_array(&env, &[7u8; 16]),
            env,
            admin,
            resolver,
            player_a,
            player_b,
        }
    }

    fn open(&self) {
        self.escrow.open_pot(
            &self.session_id,
            &self.player_a,
            &self.player_b,
            &self.token.address,
            &STAKE,
            &TIMEOUT,
        );
    }

    fn open_and_stake_both(&self) {
        self.open();
        self.escrow.stake(&self.session_id, &self.player_a);
        self.escrow.stake(&self.session_id, &self.player_b);
    }

    fn pass_deadline(&self) {
        let deadline = self.escrow.get_pot(&self.session_id).deadline_ledger;
        self.env.ledger().set_sequence_number(deadline + 1);
    }

    fn escrow_balance(&self) -> i128 {
        self.token.balance(&self.escrow.address)
    }
}

// --- happy path ---------------------------------------------------------

#[test]
fn constructor_stores_the_config() {
    let s = Setup::new();
    let config = s.escrow.get_config();
    assert_eq!(config.admin, s.admin);
    assert_eq!(config.resolver, s.resolver);
    assert_eq!(config.tokens, vec![&s.env, s.token.address.clone()]);
}

#[test]
fn winner_takes_the_whole_pot() {
    let s = Setup::new();
    s.open_and_stake_both();

    assert_eq!(s.token.balance(&s.player_a), START_BALANCE - STAKE);
    assert_eq!(s.token.balance(&s.player_b), START_BALANCE - STAKE);
    assert_eq!(s.escrow_balance(), 2 * STAKE);
    assert_eq!(s.escrow.get_pot(&s.session_id).status, PotStatus::Staked);

    s.escrow.resolve(&s.session_id, &s.player_a);

    assert_eq!(s.token.balance(&s.player_a), START_BALANCE + STAKE);
    assert_eq!(s.token.balance(&s.player_b), START_BALANCE - STAKE);
    assert_eq!(s.escrow_balance(), 0);
    assert_eq!(s.escrow.get_pot(&s.session_id).status, PotStatus::Resolved);
}

#[test]
fn pot_stays_open_until_both_players_stake() {
    let s = Setup::new();
    s.open();
    s.escrow.stake(&s.session_id, &s.player_a);

    let pot = s.escrow.get_pot(&s.session_id);
    assert_eq!(pot.status, PotStatus::Open);
    assert!(pot.player_a_staked);
    assert!(!pot.player_b_staked);
}

#[test]
fn draw_refunds_each_stake_to_its_owner() {
    let s = Setup::new();
    s.open_and_stake_both();

    s.escrow.refund(&s.session_id);

    assert_eq!(s.token.balance(&s.player_a), START_BALANCE);
    assert_eq!(s.token.balance(&s.player_b), START_BALANCE);
    assert_eq!(s.escrow_balance(), 0);
    assert_eq!(s.escrow.get_pot(&s.session_id).status, PotStatus::Refunded);
}

#[test]
fn refund_only_returns_stakes_that_were_made() {
    let s = Setup::new();
    s.open();
    s.escrow.stake(&s.session_id, &s.player_a);

    s.escrow.refund(&s.session_id);

    assert_eq!(s.token.balance(&s.player_a), START_BALANCE);
    assert_eq!(s.token.balance(&s.player_b), START_BALANCE);
    assert_eq!(s.escrow_balance(), 0);
}

#[test]
fn pots_are_independent_per_session() {
    let s = Setup::new();
    s.open_and_stake_both();
    let other = BytesN::from_array(&s.env, &[8u8; 16]);
    s.escrow.open_pot(
        &other,
        &s.player_a,
        &s.player_b,
        &s.token.address,
        &STAKE,
        &TIMEOUT,
    );
    s.escrow.stake(&other, &s.player_a);

    s.escrow.resolve(&s.session_id, &s.player_b);

    assert_eq!(s.escrow_balance(), STAKE);
    assert_eq!(s.escrow.get_pot(&other).status, PotStatus::Open);
}

// --- resolve guards -----------------------------------------------------

#[test]
fn a_pot_cannot_be_resolved_twice() {
    let s = Setup::new();
    s.open_and_stake_both();
    s.escrow.resolve(&s.session_id, &s.player_a);

    let second = s.escrow.try_resolve(&s.session_id, &s.player_b);

    assert_eq!(second, Err(Ok(Error::PotNotStaked)));
    assert_eq!(s.token.balance(&s.player_b), START_BALANCE - STAKE);
}

#[test]
fn a_resolved_pot_cannot_be_refunded() {
    let s = Setup::new();
    s.open_and_stake_both();
    s.escrow.resolve(&s.session_id, &s.player_a);

    assert_eq!(
        s.escrow.try_refund(&s.session_id),
        Err(Ok(Error::PotNotOpen))
    );
}

#[test]
fn a_refunded_pot_cannot_be_resolved() {
    let s = Setup::new();
    s.open_and_stake_both();
    s.escrow.refund(&s.session_id);

    assert_eq!(
        s.escrow.try_resolve(&s.session_id, &s.player_a),
        Err(Ok(Error::PotNotStaked))
    );
}

#[test]
fn resolver_cannot_pay_someone_outside_the_pot() {
    let s = Setup::new();
    s.open_and_stake_both();
    let outsider = Address::generate(&s.env);

    let result = s.escrow.try_resolve(&s.session_id, &outsider);

    assert_eq!(result, Err(Ok(Error::InvalidWinner)));
    assert_eq!(s.token.balance(&outsider), 0);
    assert_eq!(s.escrow_balance(), 2 * STAKE);
}

#[test]
fn resolver_cannot_pay_the_escrow_itself() {
    let s = Setup::new();
    s.open_and_stake_both();

    let result = s.escrow.try_resolve(&s.session_id, &s.escrow.address);

    assert_eq!(result, Err(Ok(Error::InvalidWinner)));
}

#[test]
fn a_half_staked_pot_cannot_be_resolved() {
    let s = Setup::new();
    s.open();
    s.escrow.stake(&s.session_id, &s.player_a);

    assert_eq!(
        s.escrow.try_resolve(&s.session_id, &s.player_a),
        Err(Ok(Error::PotNotStaked))
    );
}

#[test]
fn an_unknown_pot_cannot_be_resolved() {
    let s = Setup::new();
    assert_eq!(
        s.escrow.try_resolve(&s.session_id, &s.player_a),
        Err(Ok(Error::PotNotFound))
    );
}

// --- staking and opening guards -----------------------------------------

#[test]
fn a_player_cannot_stake_twice() {
    let s = Setup::new();
    s.open();
    s.escrow.stake(&s.session_id, &s.player_a);

    assert_eq!(
        s.escrow.try_stake(&s.session_id, &s.player_a),
        Err(Ok(Error::AlreadyStaked))
    );
    assert_eq!(s.token.balance(&s.player_a), START_BALANCE - STAKE);
}

#[test]
fn outsiders_cannot_stake() {
    let s = Setup::new();
    s.open();
    let outsider = Address::generate(&s.env);

    assert_eq!(
        s.escrow.try_stake(&s.session_id, &outsider),
        Err(Ok(Error::NotAPlayerInPot))
    );
}

#[test]
fn a_player_who_cannot_cover_the_stake_is_refused() {
    let s = Setup::new();
    s.escrow.open_pot(
        &s.session_id,
        &s.player_a,
        &s.player_b,
        &s.token.address,
        &(START_BALANCE + 1),
        &TIMEOUT,
    );

    assert!(s.escrow.try_stake(&s.session_id, &s.player_a).is_err());
    assert_eq!(s.token.balance(&s.player_a), START_BALANCE);
    assert!(!s.escrow.get_pot(&s.session_id).player_a_staked);
}

#[test]
fn staking_into_a_staked_pot_is_refused() {
    let s = Setup::new();
    s.open_and_stake_both();

    assert_eq!(
        s.escrow.try_stake(&s.session_id, &s.player_a),
        Err(Ok(Error::PotNotOpen))
    );
}

#[test]
fn staking_into_an_unknown_pot_is_refused() {
    let s = Setup::new();
    assert_eq!(
        s.escrow.try_stake(&s.session_id, &s.player_a),
        Err(Ok(Error::PotNotFound))
    );
}

#[test]
fn stakes_must_be_positive() {
    let s = Setup::new();
    for amount in [0i128, -1] {
        assert_eq!(
            s.escrow.try_open_pot(
                &s.session_id,
                &s.player_a,
                &s.player_b,
                &s.token.address,
                &amount,
                &TIMEOUT
            ),
            Err(Ok(Error::InvalidStakeAmount))
        );
    }
}

#[test]
fn a_player_cannot_play_themselves() {
    let s = Setup::new();
    assert_eq!(
        s.escrow.try_open_pot(
            &s.session_id,
            &s.player_a,
            &s.player_a,
            &s.token.address,
            &STAKE,
            &TIMEOUT
        ),
        Err(Ok(Error::SamePlayer))
    );
}

#[test]
fn a_session_cannot_be_reused() {
    let s = Setup::new();
    s.open();
    assert_eq!(
        s.escrow.try_open_pot(
            &s.session_id,
            &s.player_a,
            &s.player_b,
            &s.token.address,
            &STAKE,
            &TIMEOUT
        ),
        Err(Ok(Error::PotAlreadyExists))
    );
}

#[test]
fn the_largest_representable_deadline_opens_successfully() {
    let s = Setup::new_at_ledger(u32::MAX - TIMEOUT);

    s.open();

    let pot = s.escrow.get_pot(&s.session_id);
    assert_eq!(pot.deadline_ledger, u32::MAX);
    assert_eq!(pot.status, PotStatus::Open);
}

#[test]
fn a_deadline_beyond_u32_is_refused_without_storing_a_pot() {
    let s = Setup::new_at_ledger(u32::MAX - TIMEOUT + 1);

    assert_eq!(
        s.escrow.try_open_pot(
            &s.session_id,
            &s.player_a,
            &s.player_b,
            &s.token.address,
            &STAKE,
            &TIMEOUT
        ),
        Err(Ok(Error::DeadlineOverflow))
    );
    assert!(matches!(
        s.escrow.try_get_pot(&s.session_id),
        Err(Ok(Error::PotNotFound))
    ));
}

#[test]
fn timeouts_must_be_within_bounds() {
    let s = Setup::new();
    for timeout in [0, MIN_TIMEOUT_LEDGERS - 1, MAX_TIMEOUT_LEDGERS + 1] {
        assert_eq!(
            s.escrow.try_open_pot(
                &s.session_id,
                &s.player_a,
                &s.player_b,
                &s.token.address,
                &STAKE,
                &timeout
            ),
            Err(Ok(Error::InvalidTimeout))
        );
    }
}

#[test]
fn a_stake_above_the_maximum_is_a_typed_error() {
    let s = Setup::new();
    for amount in [MAX_STAKE_AMOUNT + 1, i128::MAX] {
        assert_eq!(
            s.escrow.try_open_pot(
                &s.session_id,
                &s.player_a,
                &s.player_b,
                &s.token.address,
                &amount,
                &TIMEOUT
            ),
            Err(Ok(Error::InvalidStakeAmount))
        );
    }
}

#[test]
fn the_maximum_stake_can_be_staked_and_resolved() {
    let s = Setup::new();
    let minter = token::StellarAssetClient::new(&s.env, &s.token.address);
    // A classic asset balance is capped at i64::MAX, a contract's at
    // i128::MAX, so use contract addresses as the players.
    let player_a = s
        .env
        .register(PvpEscrow, (&s.admin, &s.resolver, &s.token.address));
    let player_b = s
        .env
        .register(PvpEscrow, (&s.admin, &s.resolver, &s.token.address));
    minter.mint(&player_a, &MAX_STAKE_AMOUNT);
    minter.mint(&player_b, &MAX_STAKE_AMOUNT);
    s.escrow.open_pot(
        &s.session_id,
        &player_a,
        &player_b,
        &s.token.address,
        &MAX_STAKE_AMOUNT,
        &TIMEOUT,
    );
    s.escrow.stake(&s.session_id, &player_a);
    s.escrow.stake(&s.session_id, &player_b);

    s.escrow.resolve(&s.session_id, &player_a);

    assert_eq!(s.token.balance(&player_a), 2 * MAX_STAKE_AMOUNT);
    assert_eq!(s.escrow_balance(), 0);
}

// --- token allowlist (#81) ------------------------------------------------

/// A second token with both players funded. Not yet allowed.
fn second_token<'a>(s: &Setup<'a>) -> token::Client<'a> {
    let sac = s.env.register_stellar_asset_contract_v2(s.admin.clone());
    let minter = token::StellarAssetClient::new(&s.env, &sac.address());
    minter.mint(&s.player_a, &START_BALANCE);
    minter.mint(&s.player_b, &START_BALANCE);
    token::Client::new(&s.env, &sac.address())
}

#[test]
fn pots_in_different_tokens_settle_independently() {
    let s = Setup::new();
    let other_token = second_token(&s);
    s.escrow.allow_token(&other_token.address);
    assert!(s.last_auth_was(&s.admin, "allow_token"));
    let other = BytesN::from_array(&s.env, &[8u8; 16]);
    s.open_and_stake_both();
    s.escrow.open_pot(
        &other,
        &s.player_a,
        &s.player_b,
        &other_token.address,
        &200,
        &TIMEOUT,
    );
    s.escrow.stake(&other, &s.player_a);
    s.escrow.stake(&other, &s.player_b);
    assert_eq!(s.escrow.get_pot(&other).token, other_token.address);

    s.escrow.resolve(&s.session_id, &s.player_a);

    assert_eq!(s.token.balance(&s.player_a), START_BALANCE + STAKE);
    assert_eq!(other_token.balance(&s.escrow.address), 400);

    s.escrow.refund(&other);

    assert_eq!(other_token.balance(&s.player_a), START_BALANCE);
    assert_eq!(other_token.balance(&s.player_b), START_BALANCE);
    assert_eq!(other_token.balance(&s.escrow.address), 0);
    assert_eq!(s.escrow_balance(), 0);
}

#[test]
fn a_token_off_the_allowlist_cannot_open_a_pot() {
    let s = Setup::new();
    let other_token = second_token(&s);
    assert_eq!(
        s.escrow.try_open_pot(
            &s.session_id,
            &s.player_a,
            &s.player_b,
            &other_token.address,
            &STAKE,
            &TIMEOUT
        ),
        Err(Ok(Error::TokenNotAllowed))
    );
}

#[test]
fn disallowing_a_token_blocks_new_pots_but_not_open_ones() {
    let s = Setup::new();
    s.open();
    s.escrow.disallow_token(&s.token.address);
    assert!(s.last_auth_was(&s.admin, "disallow_token"));
    assert_eq!(s.escrow.get_config().tokens, vec![&s.env]);

    let other = BytesN::from_array(&s.env, &[8u8; 16]);
    assert_eq!(
        s.escrow.try_open_pot(
            &other,
            &s.player_a,
            &s.player_b,
            &s.token.address,
            &STAKE,
            &TIMEOUT
        ),
        Err(Ok(Error::TokenNotAllowed))
    );
    s.escrow.stake(&s.session_id, &s.player_a);
    s.escrow.stake(&s.session_id, &s.player_b);
    s.escrow.resolve(&s.session_id, &s.player_a);
    assert_eq!(s.escrow_balance(), 0);
}

#[test]
fn the_allowlist_ignores_duplicates_and_is_capped() {
    let s = Setup::new();
    s.escrow.allow_token(&s.token.address);
    assert_eq!(s.escrow.get_config().tokens.len(), 1);

    for _ in 1..MAX_ALLOWED_TOKENS {
        s.escrow.allow_token(&Address::generate(&s.env));
    }
    assert_eq!(
        s.escrow.try_allow_token(&Address::generate(&s.env)),
        Err(Ok(Error::TooManyTokens))
    );
}

// --- timeouts -----------------------------------------------------------

#[test]
fn claim_before_the_deadline_is_refused() {
    let s = Setup::new();
    s.open_and_stake_both();

    assert_eq!(
        s.escrow.try_claim_refund(&s.session_id, &s.player_a),
        Err(Ok(Error::DeadlineNotReached))
    );
    assert_eq!(s.escrow_balance(), 2 * STAKE);
}

#[test]
fn claim_exactly_at_the_deadline_is_refused() {
    let s = Setup::new();
    s.open_and_stake_both();
    let deadline = s.escrow.get_pot(&s.session_id).deadline_ledger;
    s.env.ledger().set_sequence_number(deadline);

    assert_eq!(
        s.escrow.try_claim_refund(&s.session_id, &s.player_a),
        Err(Ok(Error::DeadlineNotReached))
    );
}

#[test]
fn each_player_can_reclaim_their_own_stake_after_the_deadline() {
    let s = Setup::new();
    s.open_and_stake_both();
    s.pass_deadline();

    assert_eq!(s.escrow.claim_refund(&s.session_id, &s.player_a), STAKE);
    assert_eq!(s.token.balance(&s.player_a), START_BALANCE);
    assert_eq!(s.token.balance(&s.player_b), START_BALANCE - STAKE);
    assert_eq!(s.escrow.get_pot(&s.session_id).status, PotStatus::Staked);

    s.escrow.claim_refund(&s.session_id, &s.player_b);
    assert_eq!(s.token.balance(&s.player_b), START_BALANCE);
    assert_eq!(s.escrow_balance(), 0);
    assert_eq!(s.escrow.get_pot(&s.session_id).status, PotStatus::Refunded);
}

#[test]
fn a_player_cannot_claim_twice() {
    let s = Setup::new();
    s.open_and_stake_both();
    s.pass_deadline();
    s.escrow.claim_refund(&s.session_id, &s.player_a);

    assert_eq!(
        s.escrow.try_claim_refund(&s.session_id, &s.player_a),
        Err(Ok(Error::NothingToClaim))
    );
    assert_eq!(s.escrow_balance(), STAKE);
}

#[test]
fn a_player_who_never_staked_has_nothing_to_claim() {
    let s = Setup::new();
    s.open();
    s.escrow.stake(&s.session_id, &s.player_a);
    s.pass_deadline();

    assert_eq!(
        s.escrow.try_claim_refund(&s.session_id, &s.player_b),
        Err(Ok(Error::NothingToClaim))
    );
    s.escrow.claim_refund(&s.session_id, &s.player_a);
    assert_eq!(s.escrow.get_pot(&s.session_id).status, PotStatus::Refunded);
}

#[test]
fn outsiders_cannot_claim() {
    let s = Setup::new();
    s.open_and_stake_both();
    s.pass_deadline();
    let outsider = Address::generate(&s.env);

    assert_eq!(
        s.escrow.try_claim_refund(&s.session_id, &outsider),
        Err(Ok(Error::NotAPlayerInPot))
    );
}

#[test]
fn resolve_is_blocked_once_a_player_has_claimed() {
    let s = Setup::new();
    s.open_and_stake_both();
    s.pass_deadline();
    s.escrow.claim_refund(&s.session_id, &s.player_a);

    assert_eq!(
        s.escrow.try_resolve(&s.session_id, &s.player_b),
        Err(Ok(Error::PotNotStaked))
    );
}

#[test]
fn resolve_still_works_after_the_deadline_if_nobody_claimed() {
    let s = Setup::new();
    s.open_and_stake_both();
    s.pass_deadline();

    s.escrow.resolve(&s.session_id, &s.player_b);
    assert_eq!(s.token.balance(&s.player_b), START_BALANCE + STAKE);
    assert_eq!(
        s.escrow.try_claim_refund(&s.session_id, &s.player_a),
        Err(Ok(Error::PotNotOpen))
    );
}

#[test]
fn resolver_refund_after_a_partial_claim_returns_only_what_is_left() {
    let s = Setup::new();
    s.open_and_stake_both();
    s.pass_deadline();
    s.escrow.claim_refund(&s.session_id, &s.player_a);

    s.escrow.refund(&s.session_id);

    assert_eq!(s.token.balance(&s.player_a), START_BALANCE);
    assert_eq!(s.token.balance(&s.player_b), START_BALANCE);
    assert_eq!(s.escrow_balance(), 0);
}

#[test]
fn staking_after_the_deadline_is_refused() {
    let s = Setup::new();
    s.open();
    s.escrow.stake(&s.session_id, &s.player_a);
    s.pass_deadline();

    assert_eq!(
        s.escrow.try_stake(&s.session_id, &s.player_b),
        Err(Ok(Error::DeadlinePassed))
    );
}

#[test]
fn resolver_can_refund_before_the_deadline() {
    let s = Setup::new();
    s.open_and_stake_both();

    s.escrow.refund(&s.session_id);

    assert_eq!(s.escrow_balance(), 0);
    assert_eq!(
        s.escrow.try_claim_refund(&s.session_id, &s.player_a),
        Err(Ok(Error::PotNotOpen))
    );
}

// --- authorisation ------------------------------------------------------

use soroban_sdk::testutils::{AuthorizedFunction, AuthorizedInvocation, MockAuth, MockAuthInvoke};
use soroban_sdk::{IntoVal, Symbol};

impl Setup<'_> {
    /// Replaces the blanket auth mock with a single signature from `signer`
    /// over `function(args)`.
    fn only_signed_by(
        &self,
        signer: &Address,
        function: &str,
        args: soroban_sdk::Vec<soroban_sdk::Val>,
    ) {
        self.env.mock_auths(&[MockAuth {
            address: signer,
            invoke: &MockAuthInvoke {
                contract: &self.escrow.address,
                fn_name: function,
                args,
                sub_invokes: &[],
            },
        }]);
    }

    fn last_auth_was(&self, signer: &Address, function: &str) -> bool {
        self.env.auths().iter().any(|(address, invocation)| {
            address == signer
                && matches!(
                    invocation,
                    AuthorizedInvocation {
                        function: AuthorizedFunction::Contract((contract, name, _)),
                        ..
                    } if *contract == self.escrow.address && *name == Symbol::new(&self.env, function)
                )
        })
    }
}

#[test]
fn resolve_requires_the_resolver_signature() {
    let s = Setup::new();
    s.open_and_stake_both();

    s.escrow.resolve(&s.session_id, &s.player_a);

    assert!(s.last_auth_was(&s.resolver, "resolve"));
}

#[test]
fn a_player_cannot_resolve_in_their_own_favour() {
    let s = Setup::new();
    s.open_and_stake_both();
    s.only_signed_by(
        &s.player_a,
        "resolve",
        (s.session_id.clone(), s.player_a.clone()).into_val(&s.env),
    );

    assert!(s.escrow.try_resolve(&s.session_id, &s.player_a).is_err());
    assert_eq!(s.escrow_balance(), 2 * STAKE);
}

#[test]
fn only_the_resolver_can_open_a_pot() {
    let s = Setup::new();
    let outsider = Address::generate(&s.env);
    s.only_signed_by(
        &outsider,
        "open_pot",
        (
            s.session_id.clone(),
            s.player_a.clone(),
            s.player_b.clone(),
            s.token.address.clone(),
            STAKE,
            TIMEOUT,
        )
            .into_val(&s.env),
    );

    assert!(s
        .escrow
        .try_open_pot(
            &s.session_id,
            &s.player_a,
            &s.player_b,
            &s.token.address,
            &STAKE,
            &TIMEOUT
        )
        .is_err());
}

#[test]
fn only_the_resolver_can_refund() {
    let s = Setup::new();
    s.open_and_stake_both();
    s.only_signed_by(
        &s.player_a,
        "refund",
        (s.session_id.clone(),).into_val(&s.env),
    );

    assert!(s.escrow.try_refund(&s.session_id).is_err());
    assert_eq!(s.escrow_balance(), 2 * STAKE);
}

#[test]
fn a_stake_needs_the_players_own_signature() {
    let s = Setup::new();
    s.open();
    s.only_signed_by(
        &s.resolver,
        "stake",
        (s.session_id.clone(), s.player_b.clone()).into_val(&s.env),
    );

    assert!(s.escrow.try_stake(&s.session_id, &s.player_b).is_err());
    assert_eq!(s.token.balance(&s.player_b), START_BALANCE);
}

#[test]
fn nobody_can_claim_another_players_stake() {
    let s = Setup::new();
    s.open_and_stake_both();
    s.pass_deadline();
    s.only_signed_by(
        &s.player_b,
        "claim_refund",
        (s.session_id.clone(), s.player_a.clone()).into_val(&s.env),
    );

    assert!(s
        .escrow
        .try_claim_refund(&s.session_id, &s.player_a)
        .is_err());
    assert_eq!(s.escrow_balance(), 2 * STAKE);
}

#[test]
fn only_the_admin_can_rotate_the_resolver() {
    let s = Setup::new();
    let attacker = Address::generate(&s.env);
    s.only_signed_by(
        &s.resolver,
        "set_resolver",
        (attacker.clone(),).into_val(&s.env),
    );

    assert!(s.escrow.try_set_resolver(&attacker).is_err());
    assert_eq!(s.escrow.get_config().resolver, s.resolver);
}

#[test]
fn the_admin_can_rotate_the_resolver() {
    let s = Setup::new();
    let new_resolver = Address::generate(&s.env);

    s.escrow.set_resolver(&new_resolver);

    assert!(s.last_auth_was(&s.admin, "set_resolver"));
    assert_eq!(s.escrow.get_config().resolver, new_resolver);
}

#[test]
fn only_the_admin_can_hand_over_the_admin_role() {
    let s = Setup::new();
    let attacker = Address::generate(&s.env);
    s.only_signed_by(
        &attacker,
        "propose_admin",
        (attacker.clone(),).into_val(&s.env),
    );

    assert!(s.escrow.try_propose_admin(&attacker).is_err());
    assert_eq!(s.escrow.pending_admin(), None);
    assert_eq!(s.escrow.get_config().admin, s.admin);
}

#[test]
fn deploying_requires_the_admin_signature() {
    let env = Env::default();
    env.mock_all_auths();
    let admin = Address::generate(&env);
    let resolver = Address::generate(&env);
    let token = Address::generate(&env);

    env.register(PvpEscrow, (&admin, &resolver, &token));

    let auths = env.auths();
    assert!(
        auths.iter().any(|(address, invocation)| *address == admin
            && matches!(
                invocation.function,
                AuthorizedFunction::Contract((_, ref name, _)) if *name == Symbol::new(&env, "__constructor")
            )),
        "constructor did not require admin auth: {:?}",
        auths
    );
}

#[test]
fn there_is_no_initialize_entry_point_left_to_front_run() {
    let s = Setup::new();
    let result = s.env.try_invoke_contract::<(), Error>(
        &s.escrow.address,
        &Symbol::new(&s.env, "initialize"),
        (s.admin.clone(), s.resolver.clone(), s.token.address.clone()).into_val(&s.env),
    );
    assert!(result.is_err());
}

#[test]
fn only_the_admin_can_change_the_allowlist() {
    let s = Setup::new();
    let token = Address::generate(&s.env);
    s.only_signed_by(
        &s.resolver,
        "allow_token",
        (token.clone(),).into_val(&s.env),
    );
    assert!(s.escrow.try_allow_token(&token).is_err());
    s.only_signed_by(
        &s.resolver,
        "disallow_token",
        (s.token.address.clone(),).into_val(&s.env),
    );
    assert!(s.escrow.try_disallow_token(&s.token.address).is_err());
    assert_eq!(s.escrow.get_config().tokens.len(), 1);
}

// --- events -------------------------------------------------------------

#[test]
fn resolve_publishes_the_winner_and_payout() {
    use soroban_sdk::testutils::Events as _;
    use soroban_sdk::Event as _;

    let s = Setup::new();
    s.open_and_stake_both();
    s.escrow.resolve(&s.session_id, &s.player_a);

    let expected = Resolved {
        session_id: s.session_id.clone(),
        winner: s.player_a.clone(),
        payout: 2 * STAKE,
        fee: 0,
        fee_recipient: None,
    };
    let events = s.env.events().all();
    let last = events.events().last().expect("an event").clone();
    assert_eq!(last, expected.to_xdr(&s.env, &s.escrow.address));
}

/// The last event the escrow published, decoded, so a test can name the event
/// type it expects without hand-rolling XDR.
fn last_event(s: &Setup) -> soroban_sdk::xdr::ContractEvent {
    use soroban_sdk::testutils::Events as _;
    s.env
        .events()
        .all()
        .events()
        .last()
        .expect("an event")
        .clone()
}

#[test]
fn stake_publishes_the_stake_amount() {
    use soroban_sdk::Event as _;

    let s = Setup::new();
    s.open();
    s.escrow.stake(&s.session_id, &s.player_a);

    // Without `stake_amount` an indexer would have to read the Pot to know how
    // much moved; the event must carry it.
    let expected = Staked {
        session_id: s.session_id.clone(),
        player: s.player_a.clone(),
        stake_amount: STAKE,
    };
    assert_eq!(last_event(&s), expected.to_xdr(&s.env, &s.escrow.address));
}

#[test]
fn refund_publishes_the_amount_returned_to_each_player() {
    use soroban_sdk::Event as _;

    let s = Setup::new();
    s.open_and_stake_both();
    s.escrow.refund(&s.session_id);

    let expected = Refunded {
        session_id: s.session_id.clone(),
        player_a_amount: STAKE,
        player_b_amount: STAKE,
    };
    assert_eq!(last_event(&s), expected.to_xdr(&s.env, &s.escrow.address));
}

#[test]
fn refund_event_reports_zero_for_a_player_who_never_staked() {
    use soroban_sdk::Event as _;

    let s = Setup::new();
    s.open();
    s.escrow.stake(&s.session_id, &s.player_a);
    s.escrow.refund(&s.session_id);

    // Player B never staked, so their refund is 0 — visible in the event, not
    // only inferable from the balance delta.
    let expected = Refunded {
        session_id: s.session_id.clone(),
        player_a_amount: STAKE,
        player_b_amount: 0,
    };
    assert_eq!(last_event(&s), expected.to_xdr(&s.env, &s.escrow.address));
}

#[test]
fn refund_event_reports_zero_for_a_stake_already_reclaimed() {
    use soroban_sdk::Event as _;

    let s = Setup::new();
    s.open_and_stake_both();
    s.pass_deadline();
    s.escrow.claim_refund(&s.session_id, &s.player_a);

    s.escrow.refund(&s.session_id);

    // Player A already took their stake back, so the resolver refund returns
    // nothing to them and the full stake only to B.
    let expected = Refunded {
        session_id: s.session_id.clone(),
        player_a_amount: 0,
        player_b_amount: STAKE,
    };
    assert_eq!(last_event(&s), expected.to_xdr(&s.env, &s.escrow.address));
}

// --- two-step admin transfer (#72) ---------------------------------------

#[test]
fn proposing_an_admin_moves_no_authority() {
    let s = Setup::new();
    let candidate = Address::generate(&s.env);

    s.escrow.propose_admin(&candidate);
    assert!(s.last_auth_was(&s.admin, "propose_admin"));

    assert_eq!(s.escrow.pending_admin(), Some(candidate.clone()));
    assert_eq!(s.escrow.get_config().admin, s.admin);

    // The old admin still controls every admin-gated call…
    let new_resolver = Address::generate(&s.env);
    s.escrow.set_resolver(&new_resolver);
    assert!(s.last_auth_was(&s.admin, "set_resolver"));
    assert_eq!(s.escrow.get_config().resolver, new_resolver);

    // …and the candidate controls none of them yet.
    s.only_signed_by(
        &candidate,
        "set_resolver",
        (candidate.clone(),).into_val(&s.env),
    );
    assert!(s.escrow.try_set_resolver(&candidate).is_err());
}

#[test]
fn accepting_hands_over_the_admin_role() {
    let s = Setup::new();
    let candidate = Address::generate(&s.env);
    s.escrow.propose_admin(&candidate);

    s.escrow.accept_admin();

    assert!(s.last_auth_was(&candidate, "accept_admin"));
    assert_eq!(s.escrow.get_config().admin, candidate);
    assert_eq!(s.escrow.pending_admin(), None);

    // The new admin now holds authority, the old one doesn't.
    let new_resolver = Address::generate(&s.env);
    s.escrow.set_resolver(&new_resolver);
    assert!(s.last_auth_was(&candidate, "set_resolver"));
    s.only_signed_by(
        &s.admin,
        "set_resolver",
        (s.admin.clone(),).into_val(&s.env),
    );
    assert!(s.escrow.try_set_resolver(&s.admin).is_err());
}

#[test]
fn only_the_candidate_can_accept() {
    let s = Setup::new();
    let candidate = Address::generate(&s.env);
    s.escrow.propose_admin(&candidate);

    s.only_signed_by(&s.admin, "accept_admin", ().into_val(&s.env));
    assert!(s.escrow.try_accept_admin().is_err());
    assert_eq!(s.escrow.get_config().admin, s.admin);
}

#[test]
fn accept_without_a_proposal_fails() {
    let s = Setup::new();
    assert_eq!(s.escrow.try_accept_admin(), Err(Ok(Error::NoPendingAdmin)));
}

#[test]
fn a_never_accepted_proposal_leaves_the_old_admin_in_charge() {
    let s = Setup::new();
    let typo = Address::generate(&s.env);
    let real = Address::generate(&s.env);
    s.escrow.propose_admin(&typo);

    // The old admin notices the mistake and proposes again; the typo can no
    // longer accept.
    s.escrow.propose_admin(&real);
    assert_eq!(s.escrow.pending_admin(), Some(real.clone()));
    s.escrow.accept_admin();
    assert_eq!(s.escrow.get_config().admin, real);
}

// --- platform fee (#76) ---------------------------------------------------

#[test]
fn zero_fee_pays_the_winner_the_whole_pot() {
    let s = Setup::new();
    assert_eq!(s.escrow.get_config().fee_bps, 0);
    assert_eq!(s.escrow.get_config().fee_recipient, None);
    s.open_and_stake_both();

    s.escrow.resolve(&s.session_id, &s.player_a);

    assert_eq!(s.token.balance(&s.player_a), START_BALANCE + STAKE);
    assert_eq!(s.escrow_balance(), 0);
}

#[test]
fn a_fee_splits_the_pot_with_no_rounding_leak() {
    let s = Setup::new();
    let treasury = Address::generate(&s.env);
    // 2.5% of a 1,000 pot = 25.
    s.escrow.set_fee(&250, &Some(treasury.clone()));
    assert!(s.last_auth_was(&s.admin, "set_fee"));
    s.open_and_stake_both();

    s.escrow.resolve(&s.session_id, &s.player_a);

    let pot_total = 2 * STAKE;
    let fee = pot_total * 250 / 10_000;
    assert_eq!(s.token.balance(&treasury), fee);
    assert_eq!(
        s.token.balance(&s.player_a),
        START_BALANCE - STAKE + pot_total - fee
    );
    assert_eq!(s.escrow_balance(), 0);
}

#[test]
fn an_odd_fee_rounds_down_and_the_winner_gets_the_remainder() {
    let s = Setup::new();
    let treasury = Address::generate(&s.env);
    s.escrow.set_fee(&333, &Some(treasury.clone()));
    s.open_and_stake_both();

    s.escrow.resolve(&s.session_id, &s.player_b);

    let pot_total = 2 * STAKE; // 1,000
    let fee = s.token.balance(&treasury);
    assert_eq!(fee, 33); // floor(1000 * 333 / 10000)
    assert_eq!(
        s.token.balance(&s.player_b) - (START_BALANCE - STAKE) + fee,
        pot_total
    );
    assert_eq!(s.escrow_balance(), 0);
}

#[test]
fn fee_vectors_match_an_arbitrary_precision_reference() {
    let amounts = [
        1i128,
        9_999,
        10_000,
        10_001,
        123_456_789,
        MAX_STAKE_AMOUNT * 2,
        i128::MAX,
    ];
    for amount in amounts {
        for fee_bps in [0u32, 1, 250, 333, 999, MAX_FEE_BPS] {
            let fee = PvpEscrow::fee_on(amount, fee_bps).unwrap();
            let reference =
                (BigInt::from(amount) * BigInt::from(fee_bps)) / BigInt::from(BPS_DENOMINATOR);
            let expected: i128 = reference.to_string().parse().unwrap();
            assert_eq!(fee, expected, "amount {amount}, bps {fee_bps}");
            let payout = amount - fee;
            assert_eq!(payout + fee, amount, "payout + fee must equal the pot");
        }
    }
}

#[test]
fn maximum_stake_at_maximum_fee_pays_the_exact_floor_fee() {
    let s = Setup::new();
    let minter = token::StellarAssetClient::new(&s.env, &s.token.address);
    let player_a = s
        .env
        .register(PvpEscrow, (&s.admin, &s.resolver, &s.token.address));
    let player_b = s
        .env
        .register(PvpEscrow, (&s.admin, &s.resolver, &s.token.address));
    let treasury = s
        .env
        .register(PvpEscrow, (&s.admin, &s.resolver, &s.token.address));
    minter.mint(&player_a, &MAX_STAKE_AMOUNT);
    minter.mint(&player_b, &MAX_STAKE_AMOUNT);
    s.escrow.set_fee(&MAX_FEE_BPS, &Some(treasury.clone()));
    s.escrow.open_pot(
        &s.session_id,
        &player_a,
        &player_b,
        &s.token.address,
        &MAX_STAKE_AMOUNT,
        &TIMEOUT,
    );
    s.escrow.stake(&s.session_id, &player_a);
    s.escrow.stake(&s.session_id, &player_b);

    s.escrow.resolve(&s.session_id, &player_a);

    let pot_total = MAX_STAKE_AMOUNT * 2;
    let reference =
        (BigInt::from(pot_total) * BigInt::from(MAX_FEE_BPS)) / BigInt::from(BPS_DENOMINATOR);
    let expected_fee: i128 = reference.to_string().parse().unwrap();
    let payout = s.token.balance(&player_a);
    assert_eq!(s.token.balance(&treasury), expected_fee);
    assert_eq!(payout, pot_total - expected_fee);
    assert_eq!(payout + s.token.balance(&treasury), pot_total);
    assert_eq!(s.escrow_balance(), 0);
}

#[test]
fn resolved_event_reports_payout_and_fee() {
    use soroban_sdk::testutils::Events as _;
    use soroban_sdk::Event as _;
    let s = Setup::new();
    let treasury = Address::generate(&s.env);
    s.escrow.set_fee(&1_000, &Some(treasury.clone()));
    s.open_and_stake_both();

    s.escrow.resolve(&s.session_id, &s.player_a);

    let expected = Resolved {
        session_id: s.session_id.clone(),
        winner: s.player_a.clone(),
        payout: 900,
        fee: 100,
        fee_recipient: Some(treasury),
    };
    let events = s.env.events().all();
    let last = events.events().last().expect("an event").clone();
    assert_eq!(last, expected.to_xdr(&s.env, &s.escrow.address));
}

#[test]
fn set_fee_is_capped_and_needs_a_recipient() {
    let s = Setup::new();
    let treasury = Address::generate(&s.env);
    assert_eq!(
        s.escrow.try_set_fee(&1_001, &Some(treasury.clone())),
        Err(Ok(Error::InvalidFee))
    );
    assert_eq!(
        s.escrow.try_set_fee(&100, &None),
        Err(Ok(Error::InvalidFee))
    );

    s.escrow.set_fee(&MAX_FEE_BPS, &Some(treasury.clone()));
    assert_eq!(s.escrow.get_config().fee_bps, MAX_FEE_BPS);

    s.escrow.set_fee(&0, &None);
    assert_eq!(s.escrow.get_config().fee_bps, 0);
    assert_eq!(s.escrow.get_config().fee_recipient, None);
}

#[test]
fn only_the_admin_can_set_the_fee() {
    let s = Setup::new();
    let attacker = Address::generate(&s.env);
    s.only_signed_by(
        &attacker,
        "set_fee",
        (500u32, Some(attacker.clone())).into_val(&s.env),
    );
    assert!(s.escrow.try_set_fee(&500, &Some(attacker.clone())).is_err());
    assert_eq!(s.escrow.get_config().fee_bps, 0);
}

#[test]
fn pots_snapshot_fee_terms_when_they_open() {
    let s = Setup::new();
    let treasury_1 = Address::generate(&s.env);
    let treasury_2 = Address::generate(&s.env);
    let minter = token::StellarAssetClient::new(&s.env, &s.token.address);
    minter.mint(&s.player_a, &START_BALANCE);
    minter.mint(&s.player_b, &START_BALANCE);

    s.escrow.set_fee(&250, &Some(treasury_1.clone()));
    s.open();
    let second = BytesN::from_array(&s.env, &[8u8; 16]);
    s.escrow.set_fee(&500, &Some(treasury_2.clone()));
    s.escrow.open_pot(
        &second,
        &s.player_a,
        &s.player_b,
        &s.token.address,
        &STAKE,
        &TIMEOUT,
    );

    let first_terms = s.escrow.get_pot_terms(&s.session_id);
    assert_eq!(first_terms.version, POT_TERMS_VERSION);
    assert_eq!(first_terms.fee_bps, 250);
    assert_eq!(first_terms.fee_recipient, Some(treasury_1.clone()));
    let second_terms = s.escrow.get_pot_terms(&second);
    assert_eq!(second_terms.version, POT_TERMS_VERSION);
    assert_eq!(second_terms.fee_bps, 500);
    assert_eq!(second_terms.fee_recipient, Some(treasury_2.clone()));

    for session in [&s.session_id, &second] {
        s.escrow.stake(session, &s.player_a);
        s.escrow.stake(session, &s.player_b);
    }
    s.escrow.resolve(&s.session_id, &s.player_a);
    s.escrow.resolve(&second, &s.player_b);

    assert_eq!(s.token.balance(&treasury_1), 25);
    assert_eq!(s.token.balance(&treasury_2), 50);
    assert_eq!(s.token.balance(&s.player_a), 1_975);
    assert_eq!(s.token.balance(&s.player_b), 1_950);
    assert_eq!(s.escrow_balance(), 0);
}

#[test]
fn legacy_pots_without_a_terms_snapshot_use_current_config() {
    let s = Setup::new();
    let treasury = Address::generate(&s.env);
    s.open_and_stake_both();
    s.escrow.set_fee(&500, &Some(treasury.clone()));

    // Simulate a pot stored by a release before terms snapshots existed.
    let escrow_address = s.escrow.address.clone();
    s.env.as_contract(&escrow_address, || {
        s.env
            .storage()
            .persistent()
            .remove(&DataKey::PotTerms(s.session_id.clone()));
    });

    let pot = s.escrow.get_pot(&s.session_id);
    assert_eq!(pot.status, PotStatus::Staked);
    let terms = s.escrow.get_pot_terms(&s.session_id);
    assert_eq!(terms.version, 0);
    assert_eq!(terms.fee_bps, 500);
    assert_eq!(terms.fee_recipient, Some(treasury.clone()));

    s.escrow.resolve(&s.session_id, &s.player_a);

    assert_eq!(s.token.balance(&treasury), 50);
    assert_eq!(s.token.balance(&s.player_a), START_BALANCE + STAKE - 50);
    assert_eq!(s.escrow_balance(), 0);
}

#[test]
fn fee_changes_after_open_do_not_alter_the_snapshot() {
    let s = Setup::new();
    let treasury = Address::generate(&s.env);
    s.escrow.set_fee(&250, &Some(treasury.clone()));
    s.open_and_stake_both();
    s.escrow.set_fee(&0, &None);

    assert_eq!(s.escrow.get_pot_terms(&s.session_id).fee_bps, 250);
    s.escrow.resolve(&s.session_id, &s.player_b);

    assert_eq!(s.token.balance(&treasury), 25);
    assert_eq!(s.token.balance(&s.player_b), START_BALANCE + STAKE - 25);
    assert_eq!(s.escrow_balance(), 0);
}

// --- pause (#73) ----------------------------------------------------------

#[test]
fn pause_blocks_new_pots_and_stakes() {
    let s = Setup::new();
    s.escrow.pause();
    assert!(s.last_auth_was(&s.admin, "pause"));
    assert!(s.escrow.is_paused());

    assert_eq!(
        s.escrow.try_open_pot(
            &s.session_id,
            &s.player_a,
            &s.player_b,
            &s.token.address,
            &STAKE,
            &TIMEOUT
        ),
        Err(Ok(Error::Paused))
    );
}

#[test]
fn pause_blocks_stakes_into_a_pot_opened_before() {
    let s = Setup::new();
    s.open();
    s.escrow.pause();

    assert_eq!(
        s.escrow.try_stake(&s.session_id, &s.player_a),
        Err(Ok(Error::Paused))
    );
    assert_eq!(s.token.balance(&s.player_a), START_BALANCE);
}

#[test]
fn resolve_still_works_while_paused() {
    let s = Setup::new();
    s.open_and_stake_both();
    s.escrow.pause();

    s.escrow.resolve(&s.session_id, &s.player_b);

    assert_eq!(s.token.balance(&s.player_b), START_BALANCE + STAKE);
    assert_eq!(s.escrow.get_pot(&s.session_id).status, PotStatus::Resolved);
}

#[test]
fn refund_still_works_while_paused() {
    let s = Setup::new();
    s.open();
    s.escrow.stake(&s.session_id, &s.player_a);
    s.escrow.pause();

    s.escrow.refund(&s.session_id);

    assert_eq!(s.token.balance(&s.player_a), START_BALANCE);
    assert_eq!(s.escrow.get_pot(&s.session_id).status, PotStatus::Refunded);
}

#[test]
fn claim_refund_still_works_while_paused() {
    let s = Setup::new();
    s.open_and_stake_both();
    s.escrow.pause();
    s.pass_deadline();

    s.escrow.claim_refund(&s.session_id, &s.player_a);

    assert_eq!(s.token.balance(&s.player_a), START_BALANCE);
}

#[test]
fn unpause_restores_normal_behaviour() {
    let s = Setup::new();
    s.escrow.pause();
    s.escrow.unpause();
    assert!(s.last_auth_was(&s.admin, "unpause"));
    assert!(!s.escrow.is_paused());

    s.open_and_stake_both();
    s.escrow.resolve(&s.session_id, &s.player_a);
    assert_eq!(s.token.balance(&s.player_a), START_BALANCE + STAKE);
}

#[test]
fn only_the_admin_can_pause() {
    let s = Setup::new();
    s.only_signed_by(&s.resolver, "pause", ().into_val(&s.env));
    assert!(s.escrow.try_pause().is_err());
    assert!(!s.escrow.is_paused());
}

#[test]
fn only_the_admin_can_unpause() {
    let s = Setup::new();
    s.escrow.pause();
    s.only_signed_by(&s.resolver, "unpause", ().into_val(&s.env));
    assert!(s.escrow.try_unpause().is_err());
    assert!(s.escrow.is_paused());
}

// --- upgrade (#77) --------------------------------------------------------

extern crate std;

/// The release Wasm built by `cargo build --target wasm32v1-none --release`.
fn release_wasm() -> std::vec::Vec<u8> {
    let path = concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../target/wasm32v1-none/release/pvp_escrow.wasm"
    );
    std::fs::read(path).unwrap_or_else(|_| {
        panic!("{path} is missing: run `cargo build --target wasm32v1-none --release` first")
    })
}

#[test]
fn only_the_admin_can_upgrade() {
    let s = Setup::new();
    let hash = BytesN::from_array(&s.env, &[1u8; 32]);
    s.only_signed_by(&s.resolver, "upgrade", (hash.clone(),).into_val(&s.env));
    assert!(s.escrow.try_upgrade(&hash).is_err());
}

#[test]
#[ignore = "needs the release Wasm; CI runs it after `cargo build --target wasm32v1-none --release`"]
fn upgrade_swaps_the_code_and_keeps_pots_and_funds() {
    let s = Setup::new();
    s.open_and_stake_both();
    let hash = s
        .env
        .deployer()
        .upload_contract_wasm(release_wasm().as_slice());

    s.escrow.upgrade(&hash);

    assert!(s.last_auth_was(&s.admin, "upgrade"));
    // Same address, same storage, same balance: the live pot settles normally.
    assert_eq!(s.escrow.get_pot(&s.session_id).status, PotStatus::Staked);
    assert_eq!(s.escrow_balance(), 2 * STAKE);
    s.escrow.resolve(&s.session_id, &s.player_a);
    assert_eq!(s.token.balance(&s.player_a), START_BALANCE + STAKE);
}

/// Pinned compatible Wasm. CI checks its digest before running this test.
fn previous_wasm() -> std::vec::Vec<u8> {
    let path = std::env::var("PVP_ESCROW_PREVIOUS_WASM").unwrap_or_else(|_| {
        concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/fixtures/upgrade/pvp_escrow_previous.wasm"
        )
        .into()
    });
    std::fs::read(&path).unwrap_or_else(|err| panic!("Cannot read {path}: {err}"))
}

#[test]
#[ignore = "needs the pinned previous Wasm and the release Wasm; CI verifies the fixture before testing"]
fn upgrade_rehearsal_settles_pots_created_by_the_previous_wasm() {
    let env = Env::default();
    env.mock_all_auths();

    let admin = Address::generate(&env);
    let resolver = Address::generate(&env);
    let player_a = Address::generate(&env);
    let player_b = Address::generate(&env);
    let player_c = Address::generate(&env);
    let player_d = Address::generate(&env);

    let sac = env.register_stellar_asset_contract_v2(admin.clone());
    let minter = token::StellarAssetClient::new(&env, &sac.address());
    for player in [&player_a, &player_b, &player_c, &player_d] {
        minter.mint(player, &START_BALANCE);
    }
    let token = token::Client::new(&env, &sac.address());

    // Deploy the previous release and create representative pots with it.
    let previous = previous_wasm();
    // The admin authorizes the constructor inside the deployment call.
    env.mock_all_auths_allowing_non_root_auth();
    let contract_id = env.register(previous.as_slice(), (&admin, &resolver, &sac.address()));
    env.mock_all_auths();
    let escrow = PvpEscrowClient::new(&env, &contract_id);

    let open_id = BytesN::from_array(&env, &[11u8; 16]);
    let partial_id = BytesN::from_array(&env, &[12u8; 16]);
    let funded_id = BytesN::from_array(&env, &[13u8; 16]);

    escrow.open_pot(
        &open_id,
        &player_a,
        &player_b,
        &token.address,
        &STAKE,
        &TIMEOUT,
    );
    escrow.open_pot(
        &partial_id,
        &player_a,
        &player_c,
        &token.address,
        &STAKE,
        &(TIMEOUT + 10),
    );
    escrow.stake(&partial_id, &player_a);
    escrow.open_pot(
        &funded_id,
        &player_b,
        &player_d,
        &token.address,
        &STAKE,
        &(TIMEOUT + 20),
    );
    escrow.stake(&funded_id, &player_b);
    escrow.stake(&funded_id, &player_d);

    let before_open = escrow.get_pot(&open_id);
    let before_partial = escrow.get_pot(&partial_id);
    let before_funded = escrow.get_pot(&funded_id);

    // Upgrade the live instance to the current release Wasm.
    let current_hash = env
        .deployer()
        .upload_contract_wasm(release_wasm().as_slice());
    escrow.upgrade(&current_hash);
    assert!(env.auths().iter().any(|(address, _)| *address == admin));

    // Every old pot keeps its participants, token and deadline.
    let after_open = escrow.get_pot(&open_id);
    let after_partial = escrow.get_pot(&partial_id);
    let after_funded = escrow.get_pot(&funded_id);
    for (before, after) in [
        (&before_open, &after_open),
        (&before_partial, &after_partial),
        (&before_funded, &after_funded),
    ] {
        assert_eq!(after.player_a, before.player_a);
        assert_eq!(after.player_b, before.player_b);
        assert_eq!(after.token, before.token);
        assert_eq!(after.deadline_ledger, before.deadline_ledger);
        assert_eq!(after.stake_amount, before.stake_amount);
    }
    assert_eq!(after_open.status, PotStatus::Open);
    assert_eq!(after_partial.status, PotStatus::Open);
    assert_eq!(after_funded.status, PotStatus::Staked);

    // Remaining stake reads still reflect what was deposited before upgrade.
    assert!(!after_open.player_a_staked && !after_open.player_b_staked);
    assert!(after_partial.player_a_staked && !after_partial.player_b_staked);
    assert!(after_funded.player_a_staked && after_funded.player_b_staked);
    assert_eq!(token.balance(&contract_id), 3 * STAKE);

    // One payout and one refund, without recreating any deposit.
    escrow.resolve(&funded_id, &player_b);
    assert_eq!(token.balance(&player_b), START_BALANCE + STAKE);
    assert_eq!(escrow.get_pot(&funded_id).status, PotStatus::Resolved);

    escrow.refund(&partial_id);
    assert_eq!(token.balance(&player_a), START_BALANCE);
    assert_eq!(token.balance(&player_c), START_BALANCE);
    assert_eq!(escrow.get_pot(&partial_id).status, PotStatus::Refunded);

    // The untouched open pot still holds no funds and can still be staked.
    assert_eq!(token.balance(&contract_id), 0);
    escrow.stake(&open_id, &player_a);
    assert!(escrow.get_pot(&open_id).player_a_staked);
}

// --- deployment registry (#377) -------------------------------------------

/// A single entry in `contracts/pvp-escrow/deployments.json`.
#[derive(Debug, PartialEq)]
struct DeploymentRecord {
    network: std::string::String,
    contract_id: std::string::String,
    source_commit: std::string::String,
    wasm_hash: std::string::String,
}

/// Validates a deployment registry: every record must carry a network,
/// contract ID, source commit and Wasm hash, and networks must be unique.
fn validate_deployments(records: &[DeploymentRecord]) -> Result<(), std::string::String> {
    for record in records {
        if record.network.trim().is_empty() {
            return Err("deployment record is missing a network".into());
        }
        if record.contract_id.trim().is_empty() {
            return Err(std::format!(
                "deployment for network `{}` is missing a contract ID",
                record.network
            ));
        }
        if record.source_commit.trim().is_empty() {
            return Err(std::format!(
                "deployment for network `{}` is missing a source commit",
                record.network
            ));
        }
        if record.wasm_hash.trim().is_empty() {
            return Err(std::format!(
                "deployment for network `{}` is missing a Wasm hash",
                record.network
            ));
        }
    }
    for (i, a) in records.iter().enumerate() {
        for b in &records[i + 1..] {
            if a.network == b.network {
                return Err(std::format!(
                    "duplicate deployment for network `{}`",
                    a.network
                ));
            }
        }
    }
    Ok(())
}

fn record(
    network: &str,
    contract_id: &str,
    source_commit: &str,
    wasm_hash: &str,
) -> DeploymentRecord {
    DeploymentRecord {
        network: network.into(),
        contract_id: contract_id.into(),
        source_commit: source_commit.into(),
        wasm_hash: wasm_hash.into(),
    }
}

#[test]
fn an_empty_registry_is_valid_and_reports_no_deployment() {
    let registry: std::vec::Vec<DeploymentRecord> = std::vec::Vec::new();
    assert_eq!(validate_deployments(&registry), Ok(()));
    assert!(registry.is_empty());
}

#[test]
fn a_complete_registry_validates() {
    let registry = std::vec![
        record(
            "testnet",
            "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD2KM",
            "01197aaf4f81c726aff799a0ca78c2fe06592217",
            "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        ),
        record(
            "mainnet",
            "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAFCT4",
            "01197aaf4f81c726aff799a0ca78c2fe06592217",
            "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
        ),
    ];
    assert_eq!(validate_deployments(&registry), Ok(()));
}

#[test]
fn a_registry_missing_a_wasm_hash_names_the_affected_network() {
    let registry = std::vec![
        record(
            "testnet",
            "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD2KM",
            "01197aaf4f81c726aff799a0ca78c2fe06592217",
            "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        ),
        record(
            "futurenet",
            "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAFCT4",
            "01197aaf4f81c726aff799a0ca78c2fe06592217",
            "",
        ),
    ];
    let err = validate_deployments(&registry).expect_err("missing hash must fail");
    assert!(
        err.contains("futurenet"),
        "error did not name the network: {err}"
    );
    assert!(
        err.contains("Wasm hash"),
        "error did not name the field: {err}"
    );
}
