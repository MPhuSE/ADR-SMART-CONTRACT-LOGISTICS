# ADR V2 | Paired local experiment

Check out d38d31f68a035f509977a1c380f5a79c160603fa for the executed code, or use this branch for the archived summaries. V1 remains unchanged. Node 24, Solidity 0.8.20 (Paris), Hardhat Osaka.

    npm ci
    npx hardhat test
    node scripts/paired.js

[CI tests and raw outputs](https://github.com/MPhuSE/ADR-SMART-CONTRACT-LOGISTICS/actions/runs/51390081126) · [Repeat and isolated Slither builds](https://github.com/MPhuSE/ADR-SMART-CONTRACT-LOGISTICS/actions/runs/51389940726)

34 passing tests include V1 characterization and V2 regression checks. See results/paired-summary.json for 20 run aggregates reproduced in both CI runs. The CI artifacts include per-case data and receipts with finite retention. Detector logs are results/slither-report.txt and results/slither-v2.txt.

Each seed (1–5) generates 400 claims. The same table is replayed in both versions and both reveal conditions. Divide gas by n per run. Compute paired differences within seed. Oracle writes, top-ups and refund claims are included, setup is excluded. Counts under and zero measure seats across both tiers. Miss and expertMiss count omitted disclosures. Empty counts enforced cases with no winner. Pending counts referrals.

Full participation: 875,622 vs 983,308 gas per case. Under 20% missing reveals: 825,012 vs 921,615. V1 enforced 100 cases without a winner. V2 referred 180 and enforced 1,820 with a winner. V2 assumes voters restore full deposits after each penalty. Without restoration a shortage can block assignment. Referral has no automatic recovery and underlying settlement is out of scope. This research prototype is unsuitable for real funds.

The comparison workflow triggers on pushes affecting the paired test, paired script or workflow on this branch. Check the contract revision before comparing future data.
