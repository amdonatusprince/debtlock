# Debtlock

**Clear your debts without spending a penny.**

Debtlock gives small businesses an AI agent that finds circles of debt between them and cancels what they owe each other, without any money moving.

Small businesses often owe each other in a circle. The bakery owes the mill, the mill owes the haulier, the haulier owes the caterer, and the caterer owes the bakery. Everyone is waiting for someone else to pay first, and nobody can see why, because each one sees only its own books.

Each business's agent works on its own website. Together they find the circle and take the same amount off every debt in it. Every owner approves first, and no business sees everyone's books.

```mermaid
flowchart TB
    subgraph before["Before: £3,550 owed"]
        direction LR
        B1[Bakery] -->|£900| M1[Miller]
        M1 -->|£1,200| H1[Haulier]
        H1 -->|£650| C1[Caterer]
        C1 -->|£800| B1
    end
    subgraph after["After: £950 owed"]
        direction LR
        B2[Bakery] -->|£250| M2[Miller]
        M2 -->|£550| H2[Haulier]
        H2 -.->|£0| C2[Caterer]
        C2 -->|£150| B2
    end
    before ==>|cancel £650 from every debt| after
```

Every debt falls by the same £650, so each business is exactly as well off as before. **£2,600 of debt is gone.**

## Why it matters

- **59%** of US small businesses have invoices more than 30 days overdue ([QuickBooks, 2026](https://quickbooks.intuit.com/r/small-business-data/small-business-late-payments-report-2026/)).
- **21%** of the debt in 133,191 real invoices could be cleared by cancelling circles alone ([study](https://arxiv.org/abs/2606.26126)).

**Why it needs the agentic web:** one website can't see the circle, and few businesses would hand their books to a central platform. Independent sites can each answer one narrow question instead.

## Using it

```mermaid
flowchart LR
    A[Add records<br/>photo, spreadsheet or text] --> B[Other business<br/>confirms the amount]
    B --> C[Click<br/>Find a way out]
    C --> D{Circle found?}
    D -->|No| C
    D -->|Yes| E{Every owner<br/>approves?}
    E -->|No| F[Nothing changes]
    E -->|Yes| G[Debts drop together<br/>signed receipts]
```

Owners type in plain words:

- *"I owe Musa £650 for flour, less £40 for the broken bags."*
- *"Never cancel anything over £1,000 without asking me."*
- *"Why is this safe for me?"*

## Architecture

Each business can run its own copy, so no central server is needed.

```mermaid
flowchart TB
    Owner([Business owner])
    subgraph node["One business"]
        subgraph site["Website, in the browser"]
            Agents["Neuro SAN agents<br/>Reader · Reconciler · Explainer"]
            Approve[Approval screen]
        end
        subgraph service["Always-on service"]
            Ledger[(Private ledger<br/>and owner's rules)]
            Finder[Loop finder]
            Signer[Signer]
        end
    end
    Otari[Otari<br/>AI models]
    Nanda[NANDA Index<br/>finds a partner's agent]
    Peers[Direct trading partners<br/>running the same setup]

    Owner --> Agents
    Owner --> Approve
    Agents <-->|owner's own key| Otari
    Agents -->|checked entries| Ledger
    Ledger --> Finder
    Approve --> Signer
    Finder <-->|search messages| Peers
    Signer <-->|signed promises| Peers
    Finder -.->|look up address| Nanda
```

| Part | Job |
|---|---|
| **Reader** | Turns messy records into ledger entries |
| **Reconciler** | Compares both sides. If they say £690 and £650, it clears £650 and flags £40 |
| **Explainer** | Puts each offer in plain words |
| **Loop finder** | Passes searches between direct partners |
| **Signer** | Signs only what the owner or their rules approve |

**The AI reads and explains. It never does the maths, approves or signs.**

## How a circle is found and cancelled

A payment circle is a *deadlock*, so we adapt a [1983 method](https://en.wikipedia.org/wiki/Chandy%E2%80%93Misra%E2%80%93Haas_algorithm_resource_model) for finding deadlocks between computers that see only their neighbours.

```mermaid
sequenceDiagram
    participant B as Bakery
    participant M as Miller
    participant H as Haulier
    participant C as Caterer

    Note over B,C: 1. Find: ask whoever you owe
    B->>M: Search, up to £900
    M->>H: Search, up to £900
    H->>C: Search, up to £650
    C->>B: Circle closed at £650

    Note over B,C: 2. Promise: each owner approves before signing
    B->>C: Show me the secret and your debt drops £650
    C->>H: Same promise
    H->>M: Same promise
    M->>B: Same promise

    Note over B,C: 3. Release: the secret unlocks every promise
    B->>M: Secret
    M->>H: Secret
    H->>C: Secret
    C->>B: Secret
```

- **All or nothing:** Bakery reveals the secret only once every promise is in place. If anyone refuses, the promises expire.
- **No double use:** a promised amount is reserved until it is used or expires.

## Privacy and safety

| Who | What they learn |
|---|---|
| Direct partner | The debts you share, that a search passed through, and the most it could clear so far |
| Business in a found circle | The amount being cancelled, but not who else is in it beyond its direct partners |
| Business that started the search | That a circle exists, how many firms are in it and how much it clears |
| Everyone else | Nothing |

- **Fake invoices:** a debt counts only when both businesses confirm it.
- **Malicious text in a record:** agents can only propose entries. Fixed code checks them and the owner confirms.
- **AI keys:** go straight from the browser to the model provider, never to us.

## Adding it to your business

### No website or developer

1. **Type your business name** on Debtlock's website. You get an accounts page at its own web address, and a private link that opens it.
2. **Press "Invite a business"** and send the link to someone you trade with. They join the same way, and you're connected.
3. **Add what you owe or are owed**, then press "Find a way out".

Debtlock keeps these records for you. Each business has its own database and signing key, and still reaches its partners only through signed messages.

### Your own website and server

Debtlock runs beside the website you already have, at an address such as `accounts.yourbusiness.com`. Your records and signing key stay with you.

1. **Set it up.** One command makes your accounts page and signing key.

   ```bash
   node src/join.js new data/riverside --name "Riverside Café" --trade "café, sells lunches" --site https://accounts.riversidecafe.com
   ```

2. **Start it, and open your accounts** with the private owner's link it gives you.
3. **Link to it** from your website with a button.
4. **Connect the businesses you trade with.** They connect to you the same way.

   ```bash
   node src/join.js connect data/riverside https://accounts.yoursupplier.com
   ```

The setup guide on Debtlock's website fills in these commands with your details. The same steps are in [SETUP.md](SETUP.md). You can also hand it to a developer or a coding agent.

## As more businesses join

```mermaid
flowchart LR
    A((Bakery)) --> B((Mill)) --> C((Haulier)) --> A
    C --> D((Caterer)) --> A
    N((New café)) --> B
    D --> N
```

- **Each new link can close more circles.** Three businesses are enough for the first one.
- **Nobody joins a central list.** A newcomer connects only to the businesses it already trades with.
- **The work stays small.** Each website talks only to its own partners, and a search stops after six businesses.
