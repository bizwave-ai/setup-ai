## AI documentation (.ai/)

Specs, the tasks built from them, and plans live under `.ai/` at the repository root and
are committed, so the record of what was planned and built travels with the code:

```
.ai/
  specs/<slug>/      one directory per spec: SPEC.md and its reports
    tasks/           the task files executed under that spec
  plans/             plans, kept once executed
```

- Write every spec to `.ai/specs/<slug>/`, whichever skill writes it. `<slug>` is a short
  kebab-case name for what the spec delivers (`prepare-proof`), never a ticket key or a date.
- Keep the tasks a spec is split into in its `tasks/` once done: they record what was built
  under that spec. Run state written beside them stays in the spec's directory too.
- Git-ignore a spec's working state, such as its session folder (`*.session/`); commit the
  spec, its reports and its tasks.
- Save plans to `.ai/plans/<slug>.md`, named for what they deliver.
- Write each step of a plan as a checkbox, `- [ ]`. Tick a step, `- [x]`, in the same turn
  its change lands, and add a one-line reason beside any step you skipped or changed, so the
  file holds the plan's progress across sessions and compactions.
- Commit an executed plan with the work it planned. Files under `.ai/` are records, not
  working files, so a rule against committing working files does not cover them.
