**@lyricsflip-toolkit/sdk**

***

# @lyricsflip-toolkit/sdk

## Classes

### EventDecodeError

Thrown when a contract event carries a recognized name but its fields do not
match the expected shape, indicating drift between the SDK and the contract.

`eventIndex` is the zero-based position of the event in the transaction's
event list (spanning all contracts), so callers can pin-point which event
in a multi-event transaction caused the failure.

Unknown events (names the SDK does not recognize) are silently skipped and
never produce this error. Only events whose names match a known type trigger
strict field validation.

#### Extends

- `Error`

#### Constructors

##### Constructor

> **new EventDecodeError**(`eventName`, `eventIndex`, `field`): [`EventDecodeError`](#eventdecodeerror)

###### Parameters

###### eventName

`string`

###### eventIndex

`number`

###### field

`string`

###### Returns

[`EventDecodeError`](#eventdecodeerror)

###### Overrides

`Error.constructor`

#### Properties

##### eventIndex

> `readonly` **eventIndex**: `number`

Zero-based index of the offending event in the full transaction event list.

##### eventName

> `readonly` **eventName**: `string`

The event name as published by the contract (snake_case).

***

### InvalidAmountError

Thrown for a malformed or out-of-range amount.

#### Extends

- `Error`

#### Constructors

##### Constructor

> **new InvalidAmountError**(`message`): [`InvalidAmountError`](#invalidamounterror)

###### Parameters

###### message

`string`

###### Returns

[`InvalidAmountError`](#invalidamounterror)

###### Overrides

`Error.constructor`

***

### InvalidClaimRefundEnvelopeError

#### Extends

- `Error`

#### Constructors

##### Constructor

> **new InvalidClaimRefundEnvelopeError**(`reason`): [`InvalidClaimRefundEnvelopeError`](#invalidclaimrefundenvelopeerror)

###### Parameters

###### reason

`string`

###### Returns

[`InvalidClaimRefundEnvelopeError`](#invalidclaimrefundenvelopeerror)

###### Overrides

`Error.constructor`

***

### InvalidStakeAuthError

#### Extends

- `Error`

#### Constructors

##### Constructor

> **new InvalidStakeAuthError**(`reason`): [`InvalidStakeAuthError`](#invalidstakeautherror)

###### Parameters

###### reason

`string`

###### Returns

[`InvalidStakeAuthError`](#invalidstakeautherror)

###### Overrides

`Error.constructor`

***

### InvalidStakeEnvelopeError

#### Extends

- `Error`

#### Constructors

##### Constructor

> **new InvalidStakeEnvelopeError**(`reason`): [`InvalidStakeEnvelopeError`](#invalidstakeenvelopeerror)

###### Parameters

###### reason

`string`

###### Returns

[`InvalidStakeEnvelopeError`](#invalidstakeenvelopeerror)

###### Overrides

`Error.constructor`

***

### PvpEscrowClient

Typed client for `contracts/pvp-escrow`: one method per contract call.

Resolver calls (`openPot`, `resolve`, `refund`) are signed and submitted
here. Player calls (`stake`, `claim_refund`) need the player's signature,
so they are built as prepared transactions for a wallet to sign.

Adapted from Stellar-songifi/Lyricsflip_server
`src/stellar/services/escrow-contract.service.ts` for the hardened
contract (timeouts, `claim_refund`, resolver read from storage).

#### Constructors

##### Constructor

> **new PvpEscrowClient**(`rpc`, `contractId`): [`PvpEscrowClient`](#pvpescrowclient)

###### Parameters

###### rpc

[`SorobanRpc`](#sorobanrpc)

###### contractId

`string`

###### Returns

[`PvpEscrowClient`](#pvpescrowclient)

#### Properties

##### contractId

> `readonly` **contractId**: `string`

##### rpc

> `readonly` **rpc**: [`SorobanRpc`](#sorobanrpc)

#### Methods

##### assertIsClaimRefund()

> **assertIsClaimRefund**(`transaction`, `potId`, `player`): `void`

[assertIsStake](#assertisstake), for a `claim_refund(potId, player)` envelope.

###### Parameters

###### transaction

`Transaction`

###### potId

`string`

###### player

`string`

###### Returns

`void`

##### assertIsStake()

> **assertIsStake**(`transaction`, `potId`, `player`): `void`

Throws unless `transaction` is exactly one `stake(potId, player)` call on
this contract. Run it on any envelope a client hands back before it is
submitted, so a wallet can't smuggle in a different operation.

###### Parameters

###### transaction

`Transaction`

###### potId

`string`

###### player

`string`

###### Returns

`void`

##### assertIsStakeAuth()

> **assertIsStakeAuth**(`entry`, `potId`, `player`): `void`

Throws unless `entry` is an address-credentials authorisation by `player`
for exactly `stake(potId, player)` on this contract. The only nested call
it may also authorise is the stake's own token `transfer` from `player`
to this contract. Run it on every entry a client hands back.

###### Parameters

###### entry

`SorobanAuthorizationEntry`

###### potId

`string`

###### player

`string`

###### Returns

`void`

##### buildClaimRefund()

> **buildClaimRefund**(`potId`, `player`, `timeoutSeconds?`): `Promise`\<`Transaction`\>

Builds `claim_refund(potId, player)` for a player to reclaim their own
stake after the pot's deadline. Needs no server at all.

###### Parameters

###### potId

`string`

###### player

`string`

###### timeoutSeconds?

`number`

###### Returns

`Promise`\<`Transaction`\>

##### buildStake()

> **buildStake**(`potId`, `player`, `timeoutSeconds?`): `Promise`\<`Transaction`\>

Builds `stake(potId, player)` with `player` as the source, ready for the
player's wallet to sign. `timeoutSeconds` is how long they have.

###### Parameters

###### potId

`string`

###### player

`string`

###### timeoutSeconds?

`number`

###### Returns

`Promise`\<`Transaction`\>

##### buildStakeAuth()

> **buildStakeAuth**(`potId`, `player`, `relayer`, `validForLedgers?`): `Promise`\<[`StakeAuthRequest`](#stakeauthrequest)\>

For smart wallets (contract `C...` accounts) and other relayed stakes:
simulates `stake(potId, player)` from `relayer` and returns the player's
Soroban authorisation entry to sign, instead of a whole transaction.

The wallet signs the entry (its `signatureExpirationLedger` is already set
to `validForLedgers` from now), and the relayer submits it with
[buildStakeWithAuth](#buildstakewithauth). `relayer` is the account that will pay the
fee and be the transaction source.

###### Parameters

###### potId

`string`

###### player

`string`

###### relayer

`string`

###### validForLedgers?

`number` = `100`

###### Returns

`Promise`\<[`StakeAuthRequest`](#stakeauthrequest)\>

##### buildStakeWithAuth()

> **buildStakeWithAuth**(`potId`, `player`, `signedAuthEntry`, `relayer`): `Promise`\<`Transaction`\>

Builds `stake(potId, player)` from `relayer` carrying the player's signed
authorisation entry, re-simulated so the footprint and fees reflect the
signature. The relayer signs and submits the result.

###### Parameters

###### potId

`string`

###### player

`string`

###### signedAuthEntry

`SorobanAuthorizationEntry`

###### relayer

`string`

###### Returns

`Promise`\<`Transaction`\>

##### getConfig()

> **getConfig**(): `Promise`\<[`OnChainConfig`](#onchainconfig)\>

###### Returns

`Promise`\<[`OnChainConfig`](#onchainconfig)\>

##### getEvents()

> **getEvents**(`source`): `Promise`\<[`PvpEscrowEvent`](#pvpescrowevent)[]\>

This contract's events in a transaction, given its hash or a
`getTransaction` result. See `SorobanRpc.transactionEvents`.

###### Parameters

###### source

`string` \| `GetTransactionResponse`

###### Returns

`Promise`\<[`PvpEscrowEvent`](#pvpescrowevent)[]\>

##### getPot()

> **getPot**(`potId`): `Promise`\<[`OnChainPot`](#onchainpot) \| `null`\>

Reads a pot; `null` if the contract has none for `potId`.

###### Parameters

###### potId

`string`

###### Returns

`Promise`\<[`OnChainPot`](#onchainpot) \| `null`\>

##### getPotTerms()

> **getPotTerms**(`potId`): `Promise`\<[`OnChainPotTerms`](#onchainpotterms) \| `null`\>

Reads the fee terms that apply to a pot; `null` when the pot does not
exist. New pots return their open-time snapshot; legacy pots return
version `0` with the current contract fee.

###### Parameters

###### potId

`string`

###### Returns

`Promise`\<[`OnChainPotTerms`](#onchainpotterms) \| `null`\>

##### getPotView()

> **getPotView**(`potId`): `Promise`\<[`PotView`](#potview) \| `null`\>

Reads a pot and derives its per-player view against the latest ledger.
Returns `null` when the contract has no pot for `potId`.

###### Parameters

###### potId

`string`

###### Returns

`Promise`\<[`PotView`](#potview) \| `null`\>

##### getReadiness()

> **getReadiness**(`token`): `Promise`\<[`EscrowReadiness`](#escrowreadiness)\>

Reads `is_paused` and `get_config` in parallel and returns a typed
readiness snapshot. A client preparing a new match uses this to tell
maintenance from a misconfigured token before showing the UI.

- `'ready'`       — contract is live and `token` is on the allowlist.
- `'maintenance'` — `is_paused` returned `true`; operations are suspended.
- `'unsupported'` — running but `token` is absent from `get_config().tokens`.
- `'unknown'`     — either read failed; check `error` for diagnostics.

Never submits a transaction.

###### Parameters

###### token

`string`

###### Returns

`Promise`\<[`EscrowReadiness`](#escrowreadiness)\>

##### openPot()

> **openPot**(`resolver`, `params`, `options?`): `Promise`\<[`Submission`](#submission)\>

###### Parameters

###### resolver

`Keypair`

###### params

###### playerA

`string`

###### playerB

`string`

###### potId

`string`

###### stakeAmount

`string`

###### timeoutLedgers

`number`

###### token

`string`

A token contract on the allowlist (see `getConfig().tokens`).

###### options?

[`InvokeOptions`](#invokeoptions)

###### Returns

`Promise`\<[`Submission`](#submission)\>

##### refund()

> **refund**(`resolver`, `potId`, `options?`): `Promise`\<[`Submission`](#submission)\>

###### Parameters

###### resolver

`Keypair`

###### potId

`string`

###### options?

[`InvokeOptions`](#invokeoptions)

###### Returns

`Promise`\<[`Submission`](#submission)\>

##### resolve()

> **resolve**(`resolver`, `potId`, `winner`, `options?`): `Promise`\<[`Submission`](#submission)\>

###### Parameters

###### resolver

`Keypair`

###### potId

`string`

###### winner

`string`

###### options?

[`InvokeOptions`](#invokeoptions)

###### Returns

`Promise`\<[`Submission`](#submission)\>

***

### SimulationError

#### Extends

- `Error`

#### Constructors

##### Constructor

> **new SimulationError**(`method`, `contractId`, `cause`, `events?`): [`SimulationError`](#simulationerror)

###### Parameters

###### method

`string`

###### contractId

`string`

###### cause

`unknown`

###### events?

`DiagnosticEvent`[] = `[]`

###### Returns

[`SimulationError`](#simulationerror)

###### Overrides

`Error.constructor`

#### Properties

##### contractErrorCode

> `readonly` **contractErrorCode**: `number` \| `null` \| `undefined`

The contract error code decoded from the simulation's diagnostic events.
`null`: they show the failure was not a contract error. `undefined`: there
were no error events to decode.

***

### SorobanRpc

A small wrapper around Soroban JSON-RPC that keeps fee policy, retries and
the pending/failed distinction in one place.

Ported from Stellar-songifi/Lyricsflip_server
`src/stellar/services/stellar-rpc.service.ts`, without NestJS, metrics or
Node-only APIs (it runs in React Native),
and with `pending` kept separate from `failed`: an unknown outcome must
never be treated as a definite failure, or a retry could pay twice.

Given several endpoints, every request fails over between them; see
[SorobanRpc.withFailover](#withfailover).

#### Constructors

##### Constructor

> **new SorobanRpc**(`options`): [`SorobanRpc`](#sorobanrpc)

###### Parameters

###### options

[`SorobanRpcOptions`](#sorobanrpcoptions)

###### Returns

[`SorobanRpc`](#sorobanrpc)

#### Properties

##### httpTimeoutMs

> `readonly` **httpTimeoutMs**: `number`

Per-request HTTP timeout applied to every RPC call, in milliseconds.

##### networkPassphrase

> `readonly` **networkPassphrase**: `string`

#### Accessors

##### server

###### Get Signature

> **get** **server**(): `RpcServer`

The endpoint a request would try first right now.

###### Returns

`RpcServer`

#### Methods

##### buildInvocation()

> **buildInvocation**(`source`, `contractId`, `method`, `args`, `timeoutSeconds?`): `Promise`\<`Transaction`\>

Builds `contractId.method(args)` from `source` and simulates it, so the
transaction carries the footprint, resource fee and auth entries.
Throws if simulation fails; nothing has been submitted at that point.

###### Parameters

###### source

`string` \| `Account`

###### contractId

`string`

###### method

`string`

###### args

`ScVal`[]

###### timeoutSeconds?

`number` = `...`

###### Returns

`Promise`\<`Transaction`\>

##### fromXdr()

> **fromXdr**(`envelope`): `Transaction`

Deserialises an envelope a wallet signed and returned.

###### Parameters

###### envelope

`string`

###### Returns

`Transaction`

##### lookup()

> **lookup**(`hash`, `options?`): `Promise`\<[`Submission`](#submission)\>

Looks a transaction up once, for reconciliation.

###### Parameters

###### hash

`string`

###### options?

[`SubmitOptions`](#submitoptions) = `{}`

###### Returns

`Promise`\<[`Submission`](#submission)\>

##### read()

> **read**(`contractId`, `method`, `args`): `Promise`\<`unknown`\>

Simulates a read-only call and returns its decoded result. Costs nothing.

###### Parameters

###### contractId

`string`

###### method

`string`

###### args

`ScVal`[]

###### Returns

`Promise`\<`unknown`\>

##### signAndSubmit()

> **signAndSubmit**(`transaction`, `signers`, `args?`): `Promise`\<[`Submission`](#submission)\>

Signs with `signers` and submits.

###### Parameters

###### transaction

`Transaction`

###### signers

`Keypair`[]

###### args?

[`SubmitArgs`](#submitargs) = `{}`

###### Returns

`Promise`\<[`Submission`](#submission)\>

##### sponsorFee()

> **sponsorFee**(`inner`, `feeSource`): `object`

Wraps a player-signed `inner` transaction in a fee-bump paid by
`feeSource` (#60), so the player needs no XLM for fees. The inner
transaction is unchanged, so its signatures and checks
(`assertIsStake`) still apply. Returns the signed fee-bump and the most it
can cost, in stroops.

Only the server builds fee-bumps: `fromXdr` keeps refusing fee-bump
envelopes sent by clients.

###### Parameters

###### inner

`Transaction`

###### feeSource

`Keypair`

###### Returns

`object`

###### maxFee

> **maxFee**: `bigint`

###### transaction

> **transaction**: `FeeBumpTransaction`

##### submit()

> **submit**(`transaction`, `args?`): `Promise`\<[`Submission`](#submission)\>

Submits a signed transaction and waits for it to reach a ledger.
`sendTransaction` only queues; a queued transaction can still fail, so
this polls before reporting anything as confirmed.

###### Parameters

###### transaction

`Transaction` \| `FeeBumpTransaction`

###### args?

[`SubmitArgs`](#submitargs) = `{}`

A `pollAttempts` override, or options carrying it plus `eventsFrom`.

###### Returns

`Promise`\<[`Submission`](#submission)\>

##### submitSequenced()

> **submitSequenced**(`signer`, `build`, `args?`): `Promise`\<[`Submission`](#submission)\>

Builds, signs and submits a transaction from `signer`'s account without
two concurrent calls colliding on its sequence number (#59).

Calls for the same account are serialised from building until the network
has *accepted* the transaction, using a locally tracked sequence number;
waiting for the ledger happens outside the lock, so throughput isn't
limited by confirmation time. A `txBAD_SEQ` rejection (another process, or
a stale cache) refreshes the sequence from the network and retries at
once, up to `badSeqRetries` times, instead of surfacing as a failure.

###### Parameters

###### signer

`Keypair`

###### build

(`account`) => `Promise`\<`Transaction`\>

###### args?

[`SubmitArgs`](#submitargs) = `{}`

###### Returns

`Promise`\<[`Submission`](#submission)\>

##### transactionEvents()

> **transactionEvents**(`source`, `contractId?`): `Promise`\<[`PvpEscrowEvent`](#pvpescrowevent)[]\>

The pvp-escrow events of a transaction, given its hash (one `getTransaction`
request) or a `getTransaction` result already in hand (none). Pass
`contractId` to ignore other contracts. A failed transaction has no events;
a hash the node can't find throws, since its events are unknown.

###### Parameters

###### source

`string` \| `GetTransactionResponse`

###### contractId?

`string`

###### Returns

`Promise`\<[`PvpEscrowEvent`](#pvpescrowevent)[]\>

##### waitFor()

> **waitFor**(`hash`, `args?`): `Promise`\<[`Submission`](#submission)\>

Polls a submitted transaction; `pending` if it isn't visible yet.

###### Parameters

###### hash

`string`

###### args?

[`SubmitArgs`](#submitargs) = `{}`

A `pollAttempts` override, or options carrying it plus `eventsFrom`.

###### Returns

`Promise`\<[`Submission`](#submission)\>

##### withFailover()

> **withFailover**\<`T`\>(`request`, `onEndpointFailure?`): `Promise`\<`T`\>

Runs `request` against the configured endpoints until one answers. Healthy
endpoints come first, in the order given; one that just failed is skipped
for `endpointCooldownMs`, and tried only if all the others fail too.

Only network-level failures move on to the next endpoint. An answer from a
node, including an RPC or simulation error, is returned or thrown as is.
`request` may run more than once, so it must be safe to repeat.

###### Type Parameters

###### T

`T`

###### Parameters

###### request

(`server`) => `Promise`\<`T`\>

###### onEndpointFailure?

() => `void`

Called each time an endpoint fails.

###### Returns

`Promise`\<`T`\>

## Interfaces

### ClaimedEvent

#### Properties

##### amount

> **amount**: `string`

##### player

> **player**: `string`

##### sessionId

> **sessionId**: `string`

***

### FeeFallback

Why, and with what, a transaction was built without fresh fee stats.

#### Properties

##### fee

> **fee**: `string`

The inclusion fee used, in stroops.

##### reason

> **reason**: `string`

##### source

> **source**: `"cached"` \| `"floor"`

`cached`: the last good p90. `floor`: none was ever fetched.

***

### InvokeOptions

#### Properties

##### events?

> `optional` **events?**: `boolean`

Decode the contract's events into `Submission.events`.

***

### Logger

Where the SDK reports degraded behaviour. `console` satisfies it.

#### Methods

##### warn()

> **warn**(`message`): `void`

###### Parameters

###### message

`string`

###### Returns

`void`

***

### OnChainConfig

#### Properties

##### admin

> **admin**: `string`

##### feeBps

> **feeBps**: `number`

Platform fee taken from each resolved pot, in basis points (0 = none).

##### feeRecipient

> **feeRecipient**: `string` \| `null`

Receives the platform fee; `null` while `feeBps` is 0.

##### resolver

> **resolver**: `string`

##### tokens

> **tokens**: `string`[]

Token contracts `openPot` accepts.

***

### OnChainPot

#### Properties

##### deadlineLedger

> **deadlineLedger**: `number`

##### playerA

> **playerA**: `string`

##### playerAStaked

> **playerAStaked**: `boolean`

##### playerB

> **playerB**: `string`

##### playerBStaked

> **playerBStaked**: `boolean`

##### stakeAmount

> **stakeAmount**: `string`

##### status

> **status**: [`OnChainPotStatus`](#onchainpotstatus-1)

##### token

> **token**: `string`

The token contract both players stake and are paid in.

***

### OnChainPotTerms

The fee terms captured when a pot opened (`get_pot_terms`).

`version` is `1` for pots opened with snapshot support. Legacy pots opened
before snapshots return `0` with the current contract fee, which is the
fallback `resolve` uses.

#### Properties

##### feeBps

> **feeBps**: `number`

##### feeRecipient

> **feeRecipient**: `string` \| `null`

##### version

> **version**: `number`

***

### PlayerPotView

#### Properties

##### claimable

> **claimable**: `boolean`

True when this player can still call `claim_refund`.

##### depositState

> **depositState**: [`PlayerDepositState`](#playerdepositstate)

##### heldAmount

> **heldAmount**: `string`

The amount still held for this player, in stroops.

##### player

> **player**: `string`

##### returnedAmount

> **returnedAmount**: `string` \| `null`

Returned stroops, or null when the closed pot no longer records who deposited.

##### stakeAmount

> **stakeAmount**: `string`

The player's stake, in stroops.

##### staked

> **staked**: `boolean`

True while the contract still records this player's deposit.

***

### PotOpenedEvent

#### Properties

##### deadlineLedger

> **deadlineLedger**: `number`

##### playerA

> **playerA**: `string`

##### playerB

> **playerB**: `string`

##### sessionId

> **sessionId**: `string`

##### stakeAmount

> **stakeAmount**: `string`

##### token

> **token**: `string`

***

### PotView

A pot view derived from the contract's status and participant flags together
with the observed ledger height. The contract can keep `Staked` after one
player claims, so the status alone is not enough to tell whether a deposit
is still held.

#### Properties

##### fullyRefunded

> **fullyRefunded**: `boolean`

##### latestLedger

> **latestLedger**: `number`

##### pastDeadline

> **pastDeadline**: `boolean`

##### playerA

> **playerA**: [`PlayerPotView`](#playerpotview)

##### playerB

> **playerB**: [`PlayerPotView`](#playerpotview)

##### potTotal

> **potTotal**: `string`

##### remainingPot

> **remainingPot**: `string`

Total stake still held by the contract, in stroops.

##### status

> **status**: [`OnChainPotStatus`](#onchainpotstatus-1)

***

### RefundedEvent

A player who never staked gets `'0'`.

#### Properties

##### playerAAmount

> **playerAAmount**: `string`

##### playerBAmount

> **playerBAmount**: `string`

##### sessionId

> **sessionId**: `string`

***

### ResolvedEvent

The contract's `Resolved` event. `payout` went to the winner and `fee` to
`feeRecipient`; `payout + fee` is exactly the pot (`2 × stakeAmount`).

#### Properties

##### fee

> **fee**: `string`

##### feeRecipient

> **feeRecipient**: `string` \| `null`

##### payout

> **payout**: `string`

##### sessionId

> **sessionId**: `string`

##### winner

> **winner**: `string`

***

### RoleChangedEvent

#### Properties

##### address

> **address**: `string`

##### role

> **role**: `string`

`resolver` or `admin`.

***

### SorobanRpcOptions

#### Properties

##### badSeqRetries?

> `optional` **badSeqRetries?**: `number`

Immediate retries, with a refreshed sequence number, after `txBAD_SEQ`. Default 3.

##### endpointCooldownMs?

> `optional` **endpointCooldownMs?**: `number`

How long an endpoint that just failed is tried only as a last resort, in ms. Default 30,000.

##### httpTimeoutMs?

> `optional` **httpTimeoutMs?**: `number`

Per-request HTTP timeout, in milliseconds. Default 15,000. `0` disables it.

Not to be confused with `timeoutSeconds`, which is the ledger validity
window of a built transaction. This one bounds the HTTP request itself:
without it a slow or unresponsive RPC node never answers and every call
(`buildInvocation`, `read`, `sendTransaction`, `getTransaction`) hangs
indefinitely, holding the settlement request handler open.

##### logger?

> `optional` **logger?**: [`Logger`](#logger)

Receives the SDK's warnings. Default `console`.

##### maxFee?

> `optional` **maxFee?**: `bigint`

Fee ceiling per operation, in stroops. Default 10,000,000 (1 XLM).

##### networkPassphrase

> **networkPassphrase**: `string`

##### onEndpointCooldown?

> `optional` **onEndpointCooldown?**: (`event`) => `void`

###### Parameters

###### event

`HealthEvent`

###### Returns

`void`

##### onEndpointRecovery?

> `optional` **onEndpointRecovery?**: (`event`) => `void`

###### Parameters

###### event

`HealthEvent`

###### Returns

`void`

##### onEndpointSwitch?

> `optional` **onEndpointSwitch?**: (`event`) => `void`

###### Parameters

###### event

###### elapsedMs

`number`

###### from

`number`

###### to

`number`

###### Returns

`void`

##### onFeeFallback?

> `optional` **onFeeFallback?**: (`fallback`) => `void`

Called when a transaction is about to be built with a fallback inclusion
fee. Throw from it to abort the build, so nothing is submitted and the
caller can retry later.

###### Parameters

###### fallback

[`FeeFallback`](#feefallback)

###### Returns

`void`

##### pollAttempts?

> `optional` **pollAttempts?**: `number`

Poll attempts (about one per second) before calling a submission pending. Default 30.

##### rpcUrl

> **rpcUrl**: `string` \| `string`[]

One Soroban RPC endpoint, or several in order of preference. A request that
fails at the network level (timeout, connection refused, HTTP 5xx, 408 or
429) is retried on the next one.

##### timeoutSeconds?

> `optional` **timeoutSeconds?**: `number`

Seconds a built transaction stays valid. Default 60.

##### tryAgainAttempts?

> `optional` **tryAgainAttempts?**: `number`

Resubmissions when the network queue is full. Default 5.

***

### StakeAuthRequest

What [PvpEscrowClient.buildStakeAuth](#buildstakeauth) returns for a wallet to sign.

#### Properties

##### authEntryXdr

> **authEntryXdr**: `string`

Base64 `SorobanAuthorizationEntry` to sign (credentials not yet signed).

##### expirationLedger

> **expirationLedger**: `number`

Last ledger at which the signature is valid.

##### networkPassphrase

> **networkPassphrase**: `string`

##### transactionXdr

> **transactionXdr**: `string`

The simulated transaction the entry came from, for display/inspection.

***

### StakedEvent

#### Properties

##### player

> **player**: `string`

##### sessionId

> **sessionId**: `string`

##### stakeAmount

> **stakeAmount**: `string`

***

### Submission

#### Properties

##### cancelled?

> `optional` **cancelled?**: `boolean`

Confirmation was stopped locally. The transaction may still land.

##### error?

> `optional` **error?**: `string`

##### events?

> `optional` **events?**: [`PvpEscrowEvent`](#pvpescrowevent)[]

The contract's events. Only set on a `confirmed` submission that asked for
them with [SubmitOptions.eventsFrom](#eventsfrom).

##### feeFallback?

> `optional` **feeFallback?**: [`FeeFallback`](#feefallback)

Set when this client built the transaction with a fallback inclusion fee
because fresh fee stats were unavailable. A `pending` submission carrying
it may take long to land, or never do.

##### hash

> **hash**: `string`

##### ledger?

> `optional` **ledger?**: `number`

##### returnValue?

> `optional` **returnValue?**: `unknown`

##### status

> **status**: [`SubmissionStatus`](#submissionstatus-1)

***

### SubmitOptions

#### Properties

##### eventsFrom?

> `optional` **eventsFrom?**: `string`

A pvp-escrow contract id: decode its events into [Submission.events](#events-1).
Costs no extra RPC request.

##### pollAttempts?

> `optional` **pollAttempts?**: `number`

Overrides the `pollAttempts` option for this call.

##### signal?

> `optional` **signal?**: `AbortSignal`

Stop confirmation polling without cancelling the transaction.

## Type Aliases

### EscrowReadiness

> **EscrowReadiness** = \{ `config`: [`OnChainConfig`](#onchainconfig); `status`: `"ready"`; \} \| \{ `config`: [`OnChainConfig`](#onchainconfig); `status`: `"maintenance"`; \} \| \{ `config`: [`OnChainConfig`](#onchainconfig); `status`: `"unsupported"`; `token`: `string`; \} \| \{ `error`: `unknown`; `status`: `"unknown"`; \}

A snapshot of whether the escrow contract can open a new match for a given
token. Returned by [PvpEscrowClient.getReadiness](#getreadiness).

Narrow on `status`:
- `'ready'`       — live and the token is accepted.
- `'maintenance'` — paused; operations are suspended contract-wide.
- `'unsupported'` — running but the token is not on the allowlist.
- `'unknown'`     — a read call failed; `error` carries the thrown value.

***

### OnChainPotStatus

> **OnChainPotStatus** = `"open"` \| `"staked"` \| `"resolved"` \| `"refunded"`

Mirrors the contract's `PotStatus` (`#[repr(u32)]`: 0..3).

***

### PlayerDepositState

> **PlayerDepositState** = `"none"` \| `"held"` \| `"returned"` \| `"refunded"` \| `"settled"`

How a single player's deposit is described by [derivePotView](#derivepotview).

`held`: the stake is still in the pot.
`returned`: the player reclaimed their stake after the deadline and the pot
is still holding the other player's stake.
`refunded`: the whole pot has been refunded.
`settled`: the pot was resolved and paid to the winner.
`none`: no stake was deposited.

***

### PvpEscrowEvent

> **PvpEscrowEvent** = `object` & [`PotOpenedEvent`](#potopenedevent) \| `object` & [`StakedEvent`](#stakedevent) \| `object` & [`ResolvedEvent`](#resolvedevent) \| `object` & [`RefundedEvent`](#refundedevent) \| `object` & [`ClaimedEvent`](#claimedevent) \| `object` & [`RoleChangedEvent`](#rolechangedevent)

A decoded pot or role event of the `pvp-escrow` contract; narrow it on `type`.

***

### Stroops

> **Stroops** = `string`

Token amounts in base units ("stroops"), carried as decimal strings.

Amounts are never a JavaScript `number`: Soroban stores them as i128, and a
7-decimal token overflows the 2^53 safe-integer range at ~900 million
tokens. Strings cross the database, the API and the network without losing
a stroop; convert to `bigint` for arithmetic.

Ported from Stellar-songifi/Lyricsflip_server `src/stellar/amount.util.ts`.

***

### SubmissionStatus

> **SubmissionStatus** = `"confirmed"` \| `"pending"` \| `"failed"`

What a submission is known to have done.
- `confirmed`: in a ledger, succeeded.
- `pending`: may or may not land; reconcile, don't retry blindly.
- `failed`: definitely changed nothing.

***

### SubmitArgs

> **SubmitArgs** = `number` \| [`SubmitOptions`](#submitoptions)

A submission's polling budget: either a bare attempt count or full options.

## Variables

### DEFAULT\_ENDPOINT\_COOLDOWN\_MS

> `const` **DEFAULT\_ENDPOINT\_COOLDOWN\_MS**: `30000` = `30_000`

***

### DEFAULT\_HTTP\_TIMEOUT\_MS

> `const` **DEFAULT\_HTTP\_TIMEOUT\_MS**: `15000` = `15_000`

***

### I128\_MAX

> `const` **I128\_MAX**: `bigint`

***

### I128\_MIN

> `const` **I128\_MIN**: `bigint`

***

### MAX\_FEE\_BPS

> `const` **MAX\_FEE\_BPS**: `1000` = `1_000`

Highest platform fee the contract accepts, in basis points (10%).

***

### MAX\_STAKE\_AMOUNT

> `const` **MAX\_STAKE\_AMOUNT**: `bigint`

Maximum stake the escrow contract accepts in a single pot.
Mirrors `MAX_STAKE_AMOUNT` in `contracts/pvp-escrow/src/lib.rs`:
  i128::MAX / 2

***

### MAX\_TOKEN\_DECIMALS

> `const` **MAX\_TOKEN\_DECIMALS**: `38` = `38`

Largest precision the helpers accept. An i128 holds 38 full decimal digits,
so a larger scale could not represent even one whole token.

***

### PvpEscrowError

> `const` **PvpEscrowError**: `object`

The contract's error codes (`contracts/pvp-escrow/src/lib.rs`).

#### Type Declaration

##### AlreadyStaked

> `readonly` **AlreadyStaked**: `9` = `9`

##### DeadlineNotReached

> `readonly` **DeadlineNotReached**: `15` = `15`

##### DeadlineOverflow

> `readonly` **DeadlineOverflow**: `22` = `22`

##### DeadlinePassed

> `readonly` **DeadlinePassed**: `14` = `14`

##### InvalidFee

> `readonly` **InvalidFee**: `19` = `19`

##### InvalidStakeAmount

> `readonly` **InvalidStakeAmount**: `10` = `10`

##### InvalidTimeout

> `readonly` **InvalidTimeout**: `13` = `13`

##### InvalidWinner

> `readonly` **InvalidWinner**: `11` = `11`

##### NoPendingAdmin

> `readonly` **NoPendingAdmin**: `18` = `18`

##### NotAPlayerInPot

> `readonly` **NotAPlayerInPot**: `8` = `8`

##### NothingToClaim

> `readonly` **NothingToClaim**: `16` = `16`

##### NotInitialized

> `readonly` **NotInitialized**: `2` = `2`

##### Paused

> `readonly` **Paused**: `17` = `17`

##### PotAlreadyExists

> `readonly` **PotAlreadyExists**: `4` = `4`

##### PotNotFound

> `readonly` **PotNotFound**: `5` = `5`

##### PotNotOpen

> `readonly` **PotNotOpen**: `6` = `6`

##### PotNotStaked

> `readonly` **PotNotStaked**: `7` = `7`

##### SamePlayer

> `readonly` **SamePlayer**: `12` = `12`

##### TokenNotAllowed

> `readonly` **TokenNotAllowed**: `20` = `20`

##### TooManyTokens

> `readonly` **TooManyTokens**: `21` = `21`

***

### STROOPS\_PER\_TOKEN

> `const` **STROOPS\_PER\_TOKEN**: `bigint`

***

### TOKEN\_DECIMALS

> `const` **TOKEN\_DECIMALS**: `7` = `7`

Decimal places of a Stellar classic asset (and of most Soroban tokens).

## Functions

### addressCredentials()

> **addressCredentials**(`entry`): `SorobanAddressCredentials` \| `null`

The address credentials of an entry, or `null` for source-account auth.

#### Parameters

##### entry

`SorobanAuthorizationEntry`

#### Returns

`SorobanAddressCredentials` \| `null`

***

### addressToScVal()

> **addressToScVal**(`address`): `ScVal`

#### Parameters

##### address

`string`

#### Returns

`ScVal`

***

### addStroops()

> **addStroops**(`a`, `b`): `string`

#### Parameters

##### a

`string`

##### b

`string`

#### Returns

`string`

***

### assertPositiveStroops()

> **assertPositiveStroops**(`amount`, `field?`): `string`

Validates a stake and returns it normalised (no leading zeros).

#### Parameters

##### amount

`string`

##### field?

`string` = `'amount'`

#### Returns

`string`

***

### assertTokenDecimals()

> **assertTokenDecimals**(`decimals`): `number`

Throws unless `decimals` is a whole number from 0 to [MAX\_TOKEN\_DECIMALS](#max_token_decimals).

#### Parameters

##### decimals

`number`

#### Returns

`number`

***

### bytesToHex()

> **bytesToHex**(`bytes`): `string`

#### Parameters

##### bytes

`Uint8Array`

#### Returns

`string`

***

### decodeContractErrorCode()

> **decodeContractErrorCode**(`events`): `number` \| `null` \| `undefined`

Reads the error a simulation failed with from its diagnostic events (oldest
first). The host publishes an `error` event, with the `SCError` as its second
topic, in each frame the failure passes through; the last one is what the
call as a whole failed with, so an error a contract caught earlier is ignored.

#### Parameters

##### events

`DiagnosticEvent`[]

#### Returns

`number` \| `null` \| `undefined`

***

### decodePvpEscrowEvents()

> **decodePvpEscrowEvents**(`result`, `contractId?`): [`PvpEscrowEvent`](#pvpescrowevent)[]

The pvp-escrow events a `getTransaction` result carries, in the order they
were published. Other events (token transfers, admin events) are skipped,
and a transaction that did not succeed has none.

Pass `contractId` to ignore every other contract. Without it, another
contract in the same transaction could publish an event of the same shape.

Throws if an event has one of the contract's names but not its fields, which
means the SDK and the contract have drifted apart.

#### Parameters

##### result

`GetTransactionResponse`

##### contractId?

`string`

#### Returns

[`PvpEscrowEvent`](#pvpescrowevent)[]

***

### derivePotView()

> **derivePotView**(`pot`, `latestLedger`): [`PotView`](#potview)

Derives the per-player pot view from a pot and the latest ledger sequence.

#### Parameters

##### pot

[`OnChainPot`](#onchainpot)

##### latestLedger

`number`

#### Returns

[`PotView`](#potview)

***

### fromBaseUnits()

> **fromBaseUnits**(`units`, `decimals`): `string`

Converts base units to a display string at the token's precision. A token
with decimals keeps at least one decimal ("10.0"); a zero-decimal token
shows whole numbers ("10").

#### Parameters

##### units

`string`

##### decimals

`number`

#### Returns

`string`

***

### fromStroops()

> **fromStroops**(`stroops`): `string`

Converts stroops to a display string at the default seven decimals, keeping
at least one decimal ("10.0"). Same as `fromBaseUnits(stroops, TOKEN_DECIMALS)`.

#### Parameters

##### stroops

`string`

#### Returns

`string`

***

### hashHex()

> **hashHex**(`transaction`): `string`

Hex hash; `Transaction.hash()` is a Uint8Array with no radix `toString`.

#### Parameters

##### transaction

`Transaction` \| `FeeBumpTransaction`

#### Returns

`string`

***

### hexToBytes()

> **hexToBytes**(`hex`): `Uint8Array`

Hex ↔ bytes without Node's `Buffer`, so the SDK runs unchanged in React
Native and browsers.

#### Parameters

##### hex

`string`

#### Returns

`Uint8Array`

***

### isAtLeast()

> **isAtLeast**(`a`, `b`): `boolean`

#### Parameters

##### a

`string`

##### b

`string`

#### Returns

`boolean`

***

### isBadSeq()

> **isBadSeq**(`sent`): `boolean`

True when the network rejected a transaction for a stale sequence number.

#### Parameters

##### sent

`SendTransactionResponse`

#### Returns

`boolean`

***

### isContractError()

> **isContractError**(`err`, `code`, `logger?`): `boolean`

True if `err` is a simulation failure carrying contract error `code`, as
decoded from the simulation's diagnostic events. Only when there are none to
decode does it match the error message instead, and it warns when it does.

#### Parameters

##### err

`unknown`

##### code

`number`

##### logger?

[`Logger`](#logger) = `console`

#### Returns

`boolean`

***

### isEndpointFailure()

> **isEndpointFailure**(`err`): `boolean`

True when `err` means the endpoint didn't answer properly (timeout,
connection failure, HTTP 5xx, 408 or 429), so another one is worth trying.
A JSON-RPC error or a failed simulation is an answer, and returns false.

#### Parameters

##### err

`unknown`

#### Returns

`boolean`

***

### multiplyStroops()

> **multiplyStroops**(`a`, `factor`): `string`

#### Parameters

##### a

`string`

##### factor

`number` \| `bigint`

#### Returns

`string`

***

### parseStakeAmount()

> **parseStakeAmount**(`amount`, `field?`): `bigint`

Parses and validates a stake amount for pot creation, matching the
contract's `open_pot` bound: 0 < amount <= MAX_STAKE_AMOUNT.
Returns a bigint for `nativeToScVal`. Does not affect generic conversions.

#### Parameters

##### amount

`string` \| `bigint`

##### field?

`string` = `'stakeAmount'`

#### Returns

`bigint`

***

### potIdToScVal()

> **potIdToScVal**(`potId`): `ScVal`

The contract keys pots by `BytesN<16>`: a UUID is exactly 16 bytes once
the dashes are gone, so no hashing or truncation is needed.

#### Parameters

##### potId

`string`

#### Returns

`ScVal`

***

### potViewForPlayer()

> **potViewForPlayer**(`view`, `player`): [`PlayerPotView`](#playerpotview) \| `null`

Returns the view for `player`, or `null` when they are not in the pot.

#### Parameters

##### view

[`PotView`](#potview)

##### player

`string`

#### Returns

[`PlayerPotView`](#playerpotview) \| `null`

***

### toBaseUnits()

> **toBaseUnits**(`displayAmount`, `decimals`): `string`

Converts a display amount into base units at the token's precision, on the
string itself so values like "0.1" survive exactly. `decimals` comes from
the token's metadata (the SEP-41 `decimals()` of the token contract); see
the README. More fractional digits than `decimals` throw rather than round,
so "1.255" at precision two is an error, not 125 or 126.

#### Parameters

##### displayAmount

`string`

##### decimals

`number`

#### Returns

`string`

***

### toBigInt()

> **toBigInt**(`stroops`): `bigint`

Parses a stroop string, rejecting anything that isn't a whole i128.

#### Parameters

##### stroops

`string`

#### Returns

`bigint`

***

### toStroops()

> **toStroops**(`displayAmount`): `string`

Converts a display amount ("10", "10.5", "0.0000001") into stroops at the
default seven decimals. Same as `toBaseUnits(displayAmount, TOKEN_DECIMALS)`.

#### Parameters

##### displayAmount

`string`

#### Returns

`string`
