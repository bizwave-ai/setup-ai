## AI SDLC

Only Claude Code and oh-my-pi follow these phases. Codex skips this section.

Every task beyond a trivial fix runs these phases in order, each through its plugin
skill. A phase is done when its skill finishes and its findings are dealt with; only then
start the next. A task handed over by a skill or delegating agent runs only the phase it
was given; whoever delegated it runs the rest.

1. **Plan.** A large task, one that spans more than one pull request or repository or
   leaves design decisions open, gets a spec from `fd3:build-spec`. Any other task is
   planned in plan mode.
2. **Implement.** A spec is split with `fd3:split-to-tasks`, and its tasks are built with
   `fd3:implement`. A task planned in plan mode is implemented directly.
3. **Review.** Every implemented task goes through `code-review:start-cr --base <ref>`, where
   `<ref>` is the branch the task's branch forks from: `main`, or the branch below it in a
   stack. Fix what the review confirms. Tasks built with `fd3:implement` skip this phase
   when its review question was answered `yes` or `gated`: it then reviews each branch
   itself.
4. **Test.** In a repo whose app runs locally on a dev server, test the change with
   `tester:run` and fix every failure it finds; rerun until it comes back green.
5. **Prove.** Produce the pull request's proof with `pr-proof:prepare-proof`.
6. **Open.** Open the pull request with `dev-kit:pr-open`. This rule is my standing consent
   to push the branch and open it, so do that without asking.
7. **Shepherd.** Watch the open pull request with `dev-kit:pr-shepherd`.
