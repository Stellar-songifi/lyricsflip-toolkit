**@lyricsflip-toolkit/sdk**

***

# @lyricsflip-toolkit/sdk

## Classes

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

##### getPot()

> **getPot**(`potId`): `Promise`\<[`OnChainPot`](#onchainpot) \| `null`\>

Reads a pot; `null` if the contract has none for `potId`.

###### Parameters

###### potId

`string`

###### Returns

`Promise`\<[`OnChainPot`](#onchainpot) \| `null`\>

##### openPot()

> **openPot**(`resolver`, `params`): `Promise`\<[`Submission`](#submission)\>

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

###### Returns

`Promise`\<[`Submission`](#submission)\>

##### refund()

> **refund**(`resolver`, `potId`): `Promise`\<[`Submission`](#submission)\>

###### Parameters

###### resolver

`Keypair`

###### potId

`string`

###### Returns

`Promise`\<[`Submission`](#submission)\>

##### resolve()

> **resolve**(`resolver`, `potId`, `winner`): `Promise`\<[`Submission`](#submission)\>

###### Parameters

###### resolver

`Keypair`

###### potId

`string`

###### winner

`string`

###### Returns

`Promise`\<[`Submission`](#submission)\>

***

### SimulationError

#### Extends

- `Error`

#### Constructors

##### Constructor

> **new SimulationError**(`method`, `contractId`, `cause`): [`SimulationError`](#simulationerror)

###### Parameters

###### method

`string`

###### contractId

`string`

###### cause

`unknown`

###### Returns

[`SimulationError`](#simulationerror)

###### Overrides

`Error.constructor`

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

> **lookup**(`hash`): `Promise`\<[`Submission`](#submission)\>

Looks a transaction up once, for reconciliation.

###### Parameters

###### hash

`string`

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

> **signAndSubmit**(`transaction`, `signers`, `pollAttempts?`): `Promise`\<[`Submission`](#submission)\>

Signs with `signers` and submits.

###### Parameters

###### transaction

`Transaction`

###### signers

`Keypair`[]

###### pollAttempts?

`number`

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

> **submit**(`transaction`, `pollAttempts?`): `Promise`\<[`Submission`](#submission)\>

Submits a signed transaction and waits for it to reach a ledger.
`sendTransaction` only queues; a queued transaction can still fail, so
this polls before reporting anything as confirmed.

###### Parameters

###### transaction

`Transaction` \| `FeeBumpTransaction`

###### pollAttempts?

`number` = `...`

Overrides the `pollAttempts` option for this call.

###### Returns

`Promise`\<[`Submission`](#submission)\>

##### submitSequenced()

> **submitSequenced**(`signer`, `build`, `pollAttempts?`): `Promise`\<[`Submission`](#submission)\>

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

###### pollAttempts?

`number` = `...`

###### Returns

`Promise`\<[`Submission`](#submission)\>

##### waitFor()

> **waitFor**(`hash`, `pollAttempts?`): `Promise`\<[`Submission`](#submission)\>

Polls a submitted transaction; `pending` if it isn't visible yet.

###### Parameters

###### hash

`string`

###### pollAttempts?

`number` = `...`

Overrides the `pollAttempts` option for this call.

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

##### maxFee?

> `optional` **maxFee?**: `bigint`

Fee ceiling per operation, in stroops. Default 10,000,000 (1 XLM).

##### networkPassphrase

> **networkPassphrase**: `string`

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

### Submission

#### Properties

##### error?

> `optional` **error?**: `string`

##### hash

> **hash**: `string`

##### ledger?

> `optional` **ledger?**: `number`

##### returnValue?

> `optional` **returnValue?**: `unknown`

##### status

> **status**: [`SubmissionStatus`](#submissionstatus-1)

## Type Aliases

### OnChainPotStatus

> **OnChainPotStatus** = `"open"` \| `"staked"` \| `"resolved"` \| `"refunded"`

Mirrors the contract's `PotStatus` (`#[repr(u32)]`: 0..3).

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

### PvpEscrowError

> `const` **PvpEscrowError**: `object`

The contract's error codes (`contracts/pvp-escrow/src/lib.rs`).

#### Type Declaration

##### AlreadyStaked

> `readonly` **AlreadyStaked**: `9` = `9`

##### DeadlineNotReached

> `readonly` **DeadlineNotReached**: `15` = `15`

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

### bytesToHex()

> **bytesToHex**(`bytes`): `string`

#### Parameters

##### bytes

`Uint8Array`

#### Returns

`string`

***

### fromStroops()

> **fromStroops**(`stroops`): `string`

Converts stroops to a display string, keeping at least one decimal ("10.0").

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

> **isContractError**(`err`, `code`): `boolean`

True if `err` is a simulation failure carrying contract error `code`.

#### Parameters

##### err

`unknown`

##### code

`number`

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

Converts a display amount ("10", "10.5", "0.0000001") into stroops, on the
string itself so values like "0.1" survive exactly.

#### Parameters

##### displayAmount

`string`

#### Returns

`string`
