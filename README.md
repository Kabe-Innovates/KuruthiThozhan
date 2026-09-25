# KuruthiThozhan

Conversational Emergency Blood Donation Dispatch System.

## Overview

KuruthiThozhan is an emergency blood donation dispatch system designed to eliminate the friction and latency inherent in standalone mobile applications and static donor registries. Operating directly within messaging networks (Telegram and WhatsApp), the platform coordinates verified patient blood requirements with eligible nearby donors in real time.

## Key Capabilities

- **Conversational Interface:** Donors and requesters interact entirely through standard messaging applications, removing the need for dedicated mobile downloads or account creation.
- **Institutional and Community Pools:** Organizes donors into institutional chapters (College NSS/NCC units, Rotary/Lions clubs) and independent voluntary pools, ensuring high geographic donor density around medical clusters.
- **Targeted Dispatch:** Emergency requests are matched against geographic coordinates and blood compatibility matrices, dispatching direct 1-to-1 alerts to qualified donors rather than broadcasting to public groups.
- **State-Managed Requests:** Active requests track donor commitments and automatically transition to a locked state once required units are fulfilled, preventing outdated message propagation.
- **Privacy by Design:** Donor coordinates and personal identifiers are tokenized and shielded during the matching phase.
- **Eligibility and Presence Enforcement:** Built-in cooldown scheduling enforces standard medical intervals between donations, while presence toggles prevent dispatching to students away on academic breaks.

## Architecture

The system is structured using a hexagonal (ports and adapters) pattern. Core domain business logic—including compatibility mapping, spherical distance calculations, and cooldown arithmetic—is isolated from transport adapters and platform APIs.

```mermaid
flowchart TD
    subgraph Inbound["Inbound Transports"]
        Telegram["Telegram Platform Adapter"]
        WhatsApp["WhatsApp Cloud API Adapter"]
    end

    subgraph Ports["Ports"]
        PlatformPort["PlatformAdapter Interface"]
    end

    subgraph Core["Domain Core"]
        Compatibility["Compatibility Matrix"]
        Vicinity["Vicinity Engine"]
        Cooldown["Cooldown Scheduler"]
        Matcher["Dispatch Matcher"]
    end

    subgraph Application["Application Services"]
        Orchestrator["Conversation Orchestrator"]
        RateLimiter["Rate Limiter"]
        Privacy["Privacy Tokenizer"]
    end

    Telegram --> PlatformPort
    WhatsApp -.-> PlatformPort
    PlatformPort --> Orchestrator
    Orchestrator --> Application
    Application --> Core
```

## Repository Structure

```text
KuruthiThozhan/
├── kuruthi-thozhan-telegram/   # Telegram bot implementation and domain core
├── docs/                       # System documentation and specifications
├── package.json                # Workspace configuration
├── LICENSE                     # MIT License
└── README.md
```

## Getting Started

### Prerequisites

- Node.js >= 18.0.0
- npm >= 9.0.0

### Installation

Clone the repository and install workspace dependencies:

```bash
git clone git@github.com:Kabe-Innovates/KuruthiThozhan.git
cd KuruthiThozhan
npm install
```

## Documentation

Detailed design documents, state machines, and implementation notes are available in the [`docs/`](./docs) directory:

- [Problem Statement and Vision](./docs/01-problem-statement-and-vision.md)
- [System Architecture](./docs/02-system-architecture.md)
- [Conversational Flows and State Machines](./docs/03-conversational-flows.md)
- [Feasibility and Viability Analysis](./docs/04-feasibility-and-viability.md)
- [Roadmap and Task Allocation](./docs/05-mini-project-roadmap-and-tasks.md)

## License

This project is distributed under the [MIT License](LICENSE).
