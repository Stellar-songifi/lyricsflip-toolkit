//! Model-based property test for the pot state machine (#75, #374).
//!
//! Generates random sequences of `open_pot`, `stake` (either player, any
//! order), `resolve`, `refund`, `claim_refund`, ledger jumps across
//! `deadline_ledger` and fee changes over several pots and several tokens,
//! runs them against the contract (calls that fail are fine), and after
//! **every** step checks:
//!
//! 1. each token's escrow balance equals the sum of `stake_amount` over every
//!    staked flag of every non-terminal pot (`Open`/`Staked`) that uses that
//!    token;
//! 2. a pot's status only moves forward: `Open → Staked → {Resolved,
//!    Refunded}` or `Open → Refunded`, never backwards or out of a terminal
//!    state, and a staked flag is never set again once the pot is terminal;
//! 3. no money is created or lost: players + escrow + fee recipient always
//!    hold exactly what was minted, per token;
//! 4. no player is paid twice: what left a pot is never more than what went in,
//!    and a terminal pot has paid out exactly what it took in;
//! 5. an independent per-`(pot, token)` reference model tracks deposits,
//!    stakes, refunds, payouts and participant flags, and reconciles with the
//!    contract's per-pot state and per-token balances after every step.
//!
//! 256 cases with a fixed seed, so CI is deterministic. Raise
//! `PROPTEST_CASES` locally to search harder.
#![cfg(test)]

extern crate std;

use crate::{Error, PotStatus, PvpEscrow, PvpEscrowClient};
use proptest::prelude::*;
use proptest::test_runner::{Config, RngSeed};
use soroban_sdk::testutils::{Address as _, Ledger as _};
use soroban_sdk::{token, Address, BytesN, Env};
use std::vec::Vec;

const POTS: u8 = 3;
const TOKENS: u8 = 2;
const START_BALANCE: i128 = 1_000_000;
const TIMEOUT: u32 = 100;

#[derive(Clone, Debug)]
enum Op {
    Open { pot: u8, token: u8, stake: i128 },
    Stake { pot: u8, b: bool },
    Resolve { pot: u8, b_wins: bool },
    Refund { pot: u8 },
    Claim { pot: u8, b: bool },
    Advance { ledgers: u32 },
    SetFee { bps: u32 },
}

fn op() -> impl Strategy<Value = Op> {
    let pot = 0..POTS;
    let token = 0..TOKENS;
    prop_oneof![
        2 => (pot.clone(), token, 1i128..10_000)
            .prop_map(|(pot, token, stake)| Op::Open { pot, token, stake }),
        4 => (pot.clone(), any::<bool>()).prop_map(|(pot, b)| Op::Stake { pot, b }),
        2 => (pot.clone(), any::<bool>()).prop_map(|(pot, b_wins)| Op::Resolve { pot, b_wins }),
        1 => pot.clone().prop_map(|pot| Op::Refund { pot }),
        2 => (pot, any::<bool>()).prop_map(|(pot, b)| Op::Claim { pot, b }),
        2 => (0u32..2 * TIMEOUT).prop_map(|ledgers| Op::Advance { ledgers }),
        1 => (0u32..=1_000).prop_map(|bps| Op::SetFee { bps }),
    ]
}

/// Independent reference model for a single `(pot, token)` pair.
///
/// It is driven purely by the observed contract state and the escrow's
/// balance deltas, never by the contract's own bookkeeping, so a transfer
/// attributed to the wrong pot or token shows up as a mismatch.
#[derive(Clone, Debug, Default)]
struct PotModel {
    token: u8,
    stake_amount: i128,
    a_staked: bool,
    b_staked: bool,
    /// Tokens that entered the escrow for this pot.
    deposited: i128,
    /// Tokens that left the escrow for this pot.
    withdrawn: i128,
    /// Tokens still held by the escrow on behalf of this pot.
    held: i128,
}

impl PotModel {
    fn new(token: u8, stake_amount: i128) -> Self {
        PotModel {
            token,
            stake_amount,
            ..PotModel::default()
        }
    }

    fn set_staked(&mut self, b: bool, staked: bool) {
        let flag = if b {
            &mut self.b_staked
        } else {
            &mut self.a_staked
        };
        assert_ne!(*flag, staked, "duplicate stake or claim");
        *flag = staked;
    }

    fn live_stake(&self) -> i128 {
        self.stake_amount * (self.a_staked as i128 + self.b_staked as i128)
    }
}

struct World<'a> {
    env: Env,
    escrow: PvpEscrowClient<'a>,
    tokens: Vec<token::Client<'a>>,
    players: Vec<(Address, Address)>,
    treasury: Address,
    /// Per pot: last observed status.
    seen: Vec<Option<PotStatus>>,
    /// Per pot: the independent reference model, keyed by the token the pot
    /// was opened with.
    models: Vec<Option<PotModel>>,
}

fn session(env: &Env, pot: u8) -> BytesN<16> {
    BytesN::from_array(env, &[pot + 1; 16])
}

impl World<'_> {
    fn new() -> Self {
        let env = Env::default();
        env.mock_all_auths();
        env.cost_estimate().budget().reset_unlimited();
        let admin = Address::generate(&env);
        let resolver = Address::generate(&env);
        let mut tokens = Vec::new();
        let players: Vec<_> = (0..POTS)
            .map(|_| (Address::generate(&env), Address::generate(&env)))
            .collect();
        for _ in 0..TOKENS {
            let sac = env.register_stellar_asset_contract_v2(admin.clone());
            let minter = token::StellarAssetClient::new(&env, &sac.address());
            for (a, b) in &players {
                minter.mint(a, &START_BALANCE);
                minter.mint(b, &START_BALANCE);
            }
            tokens.push(token::Client::new(&env, &sac.address()));
        }
        let id = env.register(PvpEscrow, (&admin, &resolver, &tokens[0].address));
        let escrow = PvpEscrowClient::new(&env, &id);
        for token in &tokens[1..] {
            escrow.allow_token(&token.address);
        }
        World {
            escrow,
            tokens,
            treasury: Address::generate(&env),
            players,
            seen: (0..POTS).map(|_| None).collect(),
            models: (0..POTS).map(|_| None).collect(),
            env,
        }
    }

    fn token(&self, token: u8) -> &token::Client<'_> {
        &self.tokens[token as usize]
    }

    fn escrow_balance(&self, token: u8) -> i128 {
        self.token(token).balance(&self.escrow.address)
    }

    fn player(&self, pot: u8, b: bool) -> &Address {
        let (pa, pb) = &self.players[pot as usize];
        if b {
            pb
        } else {
            pa
        }
    }

    fn apply(&mut self, op: &Op) {
        let before: Vec<i128> = (0..TOKENS).map(|t| self.escrow_balance(t)).collect();
        let pot = match op {
            Op::Open { pot, .. }
            | Op::Stake { pot, .. }
            | Op::Resolve { pot, .. }
            | Op::Refund { pot }
            | Op::Claim { pot, .. } => Some(*pot),
            _ => None,
        };
        match op {
            Op::Open { pot, token, stake } => {
                let (a, b) = &self.players[*pot as usize];
                if let Ok(Ok(())) = self.escrow.try_open_pot(
                    &session(&self.env, *pot),
                    a,
                    b,
                    &self.token(*token).address,
                    stake,
                    &TIMEOUT,
                ) {
                    let slot = &mut self.models[*pot as usize];
                    assert!(slot.is_none(), "reopened pot {pot}");
                    *slot = Some(PotModel::new(*token, *stake));
                }
            }
            Op::Stake { pot, b } => {
                let player = self.player(*pot, *b);
                if let Ok(Ok(())) = self.escrow.try_stake(&session(&self.env, *pot), player) {
                    self.models[*pot as usize]
                        .as_mut()
                        .unwrap()
                        .set_staked(*b, true);
                }
            }
            Op::Resolve { pot, b_wins } => {
                let winner = self.player(*pot, *b_wins);
                let _ = self.escrow.try_resolve(&session(&self.env, *pot), winner);
            }
            Op::Refund { pot } => {
                if let Ok(Ok(())) = self.escrow.try_refund(&session(&self.env, *pot)) {
                    let model = self.models[*pot as usize].as_mut().unwrap();
                    model.a_staked = false;
                    model.b_staked = false;
                }
            }
            Op::Claim { pot, b } => {
                let player = self.player(*pot, *b);
                if let Ok(Ok(amount)) = self
                    .escrow
                    .try_claim_refund(&session(&self.env, *pot), player)
                {
                    let model = self.models[*pot as usize].as_mut().unwrap();
                    assert_eq!(amount, model.stake_amount);
                    model.set_staked(*b, false);
                }
            }
            Op::Advance { ledgers } => {
                let now = self.env.ledger().sequence();
                self.env.ledger().set_sequence_number(now + ledgers);
            }
            Op::SetFee { bps } => {
                let recipient = if *bps == 0 {
                    None
                } else {
                    Some(self.treasury.clone())
                };
                let _ = self.escrow.try_set_fee(bps, &recipient);
            }
        }
        // Attribute the escrow's balance change to the pot the call touched.
        let deltas: Vec<i128> = (0..TOKENS)
            .map(|t| self.escrow_balance(t) - before[t as usize])
            .collect();
        if let Some(p) = pot {
            let Some(model) = self.models[p as usize].as_mut() else {
                assert!(
                    deltas.iter().all(|delta| *delta == 0),
                    "unopened pot moved funds: {op:?}"
                );
                return;
            };
            let token = model.token;
            for (t, delta) in deltas.iter().enumerate() {
                if t as u8 != token {
                    assert_eq!(
                        *delta, 0,
                        "{op:?} moved token {t} funds for pot {p} opened with token {token}"
                    );
                }
            }
            let delta = deltas[token as usize];
            if delta > 0 {
                model.deposited += delta;
                model.held += delta;
            } else {
                model.withdrawn += -delta;
                model.held -= -delta;
            }
        } else {
            for (t, delta) in deltas.iter().enumerate() {
                assert_eq!(*delta, 0, "{op:?} moved token {t} escrow funds");
            }
        }
    }

    fn check(&mut self, op: &Op) {
        // 1. per-token balance == sum of live stakes for that token
        let mut live: Vec<i128> = (0..TOKENS).map(|_| 0).collect();
        for p in 0..POTS {
            let pot = match self.escrow.try_get_pot(&session(&self.env, p)) {
                Ok(Ok(pot)) => pot,
                Err(Ok(Error::PotNotFound)) => {
                    assert!(
                        self.models[p as usize].is_none(),
                        "pot {p} disappeared after {op:?}"
                    );
                    continue;
                }
                other => panic!("get_pot failed: {other:?}"),
            };
            let terminal = matches!(pot.status, PotStatus::Resolved | PotStatus::Refunded);
            let model = self.models[p as usize]
                .as_mut()
                .unwrap_or_else(|| panic!("pot {p} exists without a model after {op:?}"));
            assert_eq!(pot.token, self.tokens[model.token as usize].address);
            // 5. the reference model agrees with the contract's pot state
            assert_eq!(
                model.stake_amount, pot.stake_amount,
                "pot {p} stake amount mismatch after {op:?}"
            );
            assert_eq!(
                model.a_staked, pot.player_a_staked,
                "pot {p} player A flag mismatch after {op:?}"
            );
            assert_eq!(
                model.b_staked, pot.player_b_staked,
                "pot {p} player B flag mismatch after {op:?}"
            );
            assert_eq!(
                if terminal { 0 } else { model.live_stake() },
                model.held,
                "pot {p} model held balance != live stake after {op:?}"
            );
            if !terminal {
                live[model.token as usize] += model.live_stake();
            }
            // 2. forward-only status
            if let Some(prev) = self.seen[p as usize] {
                let ok = match (prev, pot.status) {
                    (a, b) if a == b => true,
                    (PotStatus::Open, PotStatus::Staked | PotStatus::Refunded) => true,
                    (PotStatus::Staked, PotStatus::Resolved | PotStatus::Refunded) => true,
                    _ => false,
                };
                assert!(ok, "pot {p}: {prev:?} -> {:?} after {op:?}", pot.status);
            }
            if terminal {
                assert!(
                    pot.status == PotStatus::Resolved
                        || (!pot.player_a_staked && !pot.player_b_staked),
                    "refunded pot {p} still holds a stake after {op:?}"
                );
                // 4. a settled pot paid out exactly what it took in
                assert_eq!(
                    model.deposited, model.withdrawn,
                    "terminal pot {p} in/out mismatch after {op:?}"
                );
                assert_eq!(
                    model.held, 0,
                    "terminal pot {p} still holds funds after {op:?}"
                );
            }
            // 4. never paid out more than it took in
            assert!(
                model.withdrawn <= model.deposited,
                "pot {p} paid out more than it took in after {op:?}"
            );
            self.seen[p as usize] = Some(pot.status);
        }
        for t in 0..TOKENS {
            assert_eq!(
                self.escrow_balance(t),
                live[t as usize],
                "escrow token {t} balance != live stakes after {op:?}"
            );
        }

        // 3. conservation, per token
        for t in 0..TOKENS {
            let mut total = self.escrow_balance(t) + self.token(t).balance(&self.treasury);
            for (a, b) in &self.players {
                total += self.token(t).balance(a) + self.token(t).balance(b);
            }
            assert_eq!(
                total,
                2 * START_BALANCE * POTS as i128,
                "token {t} created or lost after {op:?}"
            );
        }
    }
}

proptest! {
    #![proptest_config(Config {
        cases: 256,
        rng_seed: RngSeed::Fixed(0x5eed_0075),
        failure_persistence: None,
        ..Config::default()
    })]

    #[test]
    fn pot_invariants_hold_for_any_call_sequence(ops in proptest::collection::vec(op(), 1..40)) {
        let mut world = World::new();
        for op in &ops {
            world.apply(op);
            world.check(op);
        }
    }
}

/// Seeded regression: a resolved pot and a partially refunded pot coexist in
/// the same trace, on different tokens, with shared players.
#[test]
fn resolved_and_partially_refunded_pots_reconcile_per_token() {
    let mut world = World::new();
    let ops = [
        // Pot 0 on token 0: both stake, then resolve.
        Op::Open {
            pot: 0,
            token: 0,
            stake: 1_000,
        },
        Op::Stake { pot: 0, b: false },
        Op::Stake { pot: 0, b: true },
        Op::Resolve {
            pot: 0,
            b_wins: true,
        },
        // Pot 1 on token 1: both stake, then refund; only A claims.
        Op::Open {
            pot: 1,
            token: 1,
            stake: 2_500,
        },
        Op::Stake { pot: 1, b: false },
        Op::Stake { pot: 1, b: true },
        Op::Advance {
            ledgers: TIMEOUT + 1,
        },
        Op::Claim { pot: 1, b: false },
        // Pot 2 on token 0: opened but never staked, so it stays live.
        Op::Open {
            pot: 2,
            token: 0,
            stake: 500,
        },
    ];
    for op in &ops {
        world.apply(op);
        world.check(op);
    }
    // The partially refunded pot still holds B's stake.
    let model = world.models[1].as_ref().unwrap();
    assert_eq!(model.deposited, 5_000);
    assert_eq!(model.withdrawn, 2_500);
    assert_eq!(model.held, 2_500);
    assert!(!model.a_staked && model.b_staked);
    // The resolved pot is fully settled.
    let resolved = world.models[0].as_ref().unwrap();
    assert_eq!(resolved.deposited, resolved.withdrawn);
    assert_eq!(resolved.held, 0);
}
