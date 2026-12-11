# ECC Intelligence Core and Task Intelligence

Intelligence is optional advisory analysis inside the authenticated Command Core. The Task composer and Project editor use the existing registration, project membership, prerequisite and icon controls. Intelligence settings and derived results use migration `0025_intelligence` in the existing private application stores.

## Owner setup

1. Set `ECC_INTELLIGENCE_OPENAI_API_KEY` as a **secret** in the existing host’s runtime. For the paired private Sites design, set it on the canonical engine host (Aetherwake). The separately authorized Voyagewright frontend uses that engine while retaining its own database. Hosts with their own engine require their own runtime secret.
2. Activate the host’s new private deployment and apply the tracked migration in each application database. In the deployed ECC navigation, open **Intelligence settings**, check the configured status, and test the connection. The connection test checks access to the selected Responses model’s metadata. Generate a draft with test-only data to qualify inference on the deployed route.
3. Review data handling, set a UTC monthly database budget and optional tighter application limit, and enable the capabilities you want. Each application database and verification namespace accounts independently. To rotate or revoke access, update the private host secret and activate the updated configuration.

The application shows configuration status and never reads back a credential. Requests send bounded, redacted engineering context with `store: false`. OpenAI’s applicable API data handling still applies. Visual and restricted context require separate settings. Real credentials are unavailable in verification scopes. An injected mock is explicitly labeled and is available for qualification only.

The automatic model profile uses GPT‑6 Luna, GPT‑6.1 Terra, GPT‑6.2 Sol and GPT‑6.2 Astra. Routing uses the registered capability tier, account availability and the owner’s model and escalation settings. Configure Standard, short-context rates through the server build variable `COMMAND_CORE_INTELLIGENCE_PRICING` using the shape of `PRICE_CARD` in `sites/intelligence/pricing.mjs`. Bump the card version for a pricing change. Amounts use USD microdollars internally. Reservations include a second bounded attempt and possible cache-write fees. Missing or ambiguous usage retains an estimate against admission until the UTC budget period changes. Separate database limits do not enforce a hosting-wide aggregate budget.

Results are reusable when a fingerprint matches the current sanitized context, exact source identities, model, schema and settings revision. ECC verifies context again when inference returns. Expired results become inaccessible immediately. Cleanup physically removes expired result content and usage rows when the scoped Intelligence routes are used, including opening settings with Intelligence disabled. Budget and usage summaries report estimates and actual provider token counts where present. Routine rendering and refresh never request inference.

## Task workflow

From **New task**, open **Draft with Intelligence** and describe the desired change. Analyze the current draft or regenerate individual assistance. Edit suggestions before applying and review Task fields before submitting. The original engineering request and existing Task fields stay available for comparison. Related Task links open in separate tabs for inspection and the existing owner controls. The **Continue separately** action keeps the intake open.

| ID | Where the suggestion is used |
| --- | --- |
| INT-01 | Editable titles, objectives, scope, non-goals, risks, missing context and enabled classification suggestions |
| INT-06 | Lexical retrieval and model interpretation of actual scoped Tasks, with a comparison reason and record links |
| INT-11 | Apply a concise title to the ordinary Task form |
| INT-12 | Apply a primary Task class and review existing Project category recommendations |
| INT-13 | View a catalog icon in the composer or apply it to the existing picker in a Project or Category form |
| INT-14 | Preview and use an existing Project or subproject in Task registration |
| INT-19 | Add known, eligible Task IDs as prerequisites |
| INT-26 | Select proposed workstreams, then register them one at a time using the standard Task action |
| INT-27 | Edit and apply observable acceptance criteria |
| INT-28 | Review and explicitly apply a priority suggestion |

Each split workstream preserves its ownership and shared constraints. A dependent workstream links to already registered prerequisite workstreams. Applying or generating any suggestion leaves registration and authorization with the owner. Existing Task Engine and Verifier rules still govern subsequent actions.

## Qualification

From `agent-system/observatory`, use `npm run test:sites` and the standard browser workflow. To run only the new browser journey, build the frontend and run `node --test sites/intelligence-browser.e2e.mjs`. Use `ECC_INTELLIGENCE_CHROMIUM_PATH` to point that journey at an installed Chrome binary if needed. Set `ECC_INTELLIGENCE_CAPTURE_DIR` to capture private synthetic evidence. The real provider smoke is opt-in through `node sites/intelligence/live-canary.mjs`. It accepts the runtime secret or a hidden terminal prompt and sends only synthetic fixtures. The default run requests each Task capability once under a $0.20 maximum admission budget. Optional capability IDs narrow the run.

On December 10, 2026, the supplied project credential passed model lookup for all four configured API IDs and produced a validated fixture response for each of the ten Task capabilities. The server recorded an estimated $0.007517. The canary ran locally against the live API, using synthetic ECC context. Hosted activation and owner acceptance require their own observations.

See [shared service contract](intelligence-contract.md) for peer integration.
