# Testing a payout end to end

This guide walks through one full Tally payout on testnet.

1. **Size the issue first.** A team member adds one size label (XS, S, M or L)
   to the issue before anyone opens a pull request. Later labels are ignored.
2. **Start the contributor node.** Open `/contributor`, enter your GitHub
   username, press the faucet button and wait for the channel to be ready.
3. **Open a pull request.** Put `Closes #N` in the description and change at
   least the team's minimum number of lines (default 10).
4. **Get it approved.** A different person on the reviewer list must approve.
   The author cannot approve their own pull request.
5. **Wait for green CI.** Every check on the merge commit must pass.
6. **Merge.** Tally evaluates the seven rules and pays from the invoice pool.
7. **Check the result.** See `/activity` for the payment and `/verify` to
   recompute the decision log in your browser.
