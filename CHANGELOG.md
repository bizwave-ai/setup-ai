# Changelog

## [0.4.0](https://github.com/bizwave-ai/setup-ai/compare/v0.3.0...v0.4.0) (2027-01-01)


### ⚠ BREAKING CHANGES

* setup-ai needs Node 24 or newer; 0.3.0 ran on Node 22.18.
* `test-writing` is no longer a separate choice. It installs with `tests`, and a profile that lists `test-writing` now selects the Tests rules too.

### Features

* rebuild setup-ai as a bilingual TUI with scoped installs and recovery ([#28](https://github.com/bizwave-ai/setup-ai/issues/28)) ([e1bf453](https://github.com/bizwave-ai/setup-ai/commit/e1bf4532e46f4239bf7b81cc2492f1e573843c77))
* choose items in a full-screen wizard in Polish or English, with a preview, a review of the changes and **Retry failed** for what did not install
* install skills, MCP servers, security hooks and the `attention-kind` style in a project or globally, for the agents that support them
* add Collegium as an opt-in plugin, with separate consent for delegating to Codex and oh-my-pi
* set eval accounts and limits per agent
* read a missing MCP key from 1Password through `opp`


### Bug Fixes

* stop child processes when setup is interrupted, and skip only the items that depend on a failed one
* keep the fields you added to an MCP server entry when setup registers it again
* guard the 1Password commands a project names, also from globally installed hooks

## [0.3.0](https://github.com/bizwave-ai/setup-ai/compare/v0.2.0...v0.3.0) (2026-12-25)


### ⚠ BREAKING CHANGES

* a profile that lists `web-search-rule` in `globalItems` or `projectItems` now stops with an error; list `firecrawl` in `globalItems` instead.
* `attention-kind` installs only globally, so a profile that lists it in `projectItems` stops with an error; move it to `globalItems`.
* installing `attention-kind` now sets `outputStyle` in `settings.json` and replaces the style selected there.

### Features

* fix conflicting installed rules and merge firecrawl choices ([#26](https://github.com/bizwave-ai/setup-ai/issues/26)) ([62662ec](https://github.com/bizwave-ai/setup-ai/commit/62662ec4a9bf30fcfe712bb0d30b1f13f8e05296))
* install the firecrawl server and its web search rule as one choice, with WebFetch and WebSearch as the fallback when firecrawl is unavailable
* update the `attention-kind` style to upstream attention-span 0.14 and turn it on in every Claude config dir
* show a blocking question in red, above a `## Follow-ups` section, in the reply rules


### Bug Fixes

* save effort for `opus` and `sonnet` under the 5.6 model names, which those aliases use from Claude Code 2.1.354
* exempt `.ai/` records from the working files rule
* make the AI SDLC rule a standing consent to push and open pull requests, and keep delegated tasks to their own phase
* stop the tool hygiene rule from promising hooks that may not be installed
* ship the AGPL-3.0 licence of `attention-kind` and declare it in the package licence

## [0.2.0](https://github.com/bizwave-ai/setup-ai/compare/v0.1.0...v0.2.0) (2026-12-13)


### Features

* add AI documentation and AI SDLC rules ([#22](https://github.com/bizwave-ai/setup-ai/issues/22)) ([d9d4ced](https://github.com/bizwave-ai/setup-ai/commit/d9d4ced0a0b1741af70a5ffcddefe3e2db53a9bd))
* add Claude Code settings as a global-only category ([#21](https://github.com/bizwave-ai/setup-ai/issues/21)) ([f769a9f](https://github.com/bizwave-ai/setup-ai/commit/f769a9f4558284249715fbf4d45650de3d7b6023))
* add golden tests and user-visible bugs to the testing rules ([#23](https://github.com/bizwave-ai/setup-ai/issues/23)) ([5bf690e](https://github.com/bizwave-ai/setup-ai/commit/5bf690efce765c3f5b3645b139ade842d266cf80))
* add interactive rules and guard secret-store reads ([#19](https://github.com/bizwave-ai/setup-ai/issues/19)) ([9f40e0e](https://github.com/bizwave-ai/setup-ai/commit/9f40e0ef8b3170d355599f97ffb8e64a7a3c9a21))
* add opt-in categories and clean up setup backups after a successful install ([618f177](https://github.com/bizwave-ai/setup-ai/commit/618f1777038d2a569b494fddb69867c25c822715))
* add selectable rule groups and bundle wt ([#14](https://github.com/bizwave-ai/setup-ai/issues/14)) ([a4fa2d8](https://github.com/bizwave-ai/setup-ai/commit/a4fa2d8ecfff641e2d4421e90ca57382d0bcc7e2))
* add testing rules and an eval for them ([#16](https://github.com/bizwave-ai/setup-ai/issues/16)) ([a7a32c0](https://github.com/bizwave-ai/setup-ai/commit/a7a32c0bc99bb8807419fa0799ce02d216775936))
* bundle wt-clean, add wt --base and install test-writing ([#24](https://github.com/bizwave-ai/setup-ai/issues/24)) ([fd38bc1](https://github.com/bizwave-ai/setup-ai/commit/fd38bc12b3e3b20559b5dfcbec24b245c758b0c9))
* install readability rules and give them to Codex and oh-my-pi ([#12](https://github.com/bizwave-ai/setup-ai/issues/12)) ([69b370d](https://github.com/bizwave-ai/setup-ai/commit/69b370d173b137825a0cf2780d4b05b1c3d779c5))
* make setup agent-first with exact install scopes ([#18](https://github.com/bizwave-ai/setup-ai/issues/18)) ([1cab8a3](https://github.com/bizwave-ai/setup-ai/commit/1cab8a354f6a3f1907fea2dcd48d56263237d968))
* provision Agent Browser with its skill ([#13](https://github.com/bizwave-ai/setup-ai/issues/13)) ([6bbebb6](https://github.com/bizwave-ai/setup-ai/commit/6bbebb6a787873a8bdd9234be0d1c5484b313e32))


### Bug Fixes

* guard Grep searches through secret files ([#20](https://github.com/bizwave-ai/setup-ai/issues/20)) ([caef5c2](https://github.com/bizwave-ai/setup-ai/commit/caef5c2c77ed21aa544576c6c2de9bb96bfbd9ac))
* keep installation output concise ([#11](https://github.com/bizwave-ai/setup-ai/issues/11)) ([cc3e916](https://github.com/bizwave-ai/setup-ai/commit/cc3e916147420b2fc7610b390eb7b8ba5b3ba2c2))
* leave the generated CHANGELOG out of Biome ([#5](https://github.com/bizwave-ai/setup-ai/issues/5)) ([3d5cef0](https://github.com/bizwave-ai/setup-ai/commit/3d5cef0bcdcd30aaa8c2412380c152f26af6c83d))
* run the interview outside a Claude Code session and say why claude failed ([#9](https://github.com/bizwave-ai/setup-ai/issues/9)) ([615a9e6](https://github.com/bizwave-ai/setup-ai/commit/615a9e62a185b0a6eedf9e19fb94a3e81823ff87))

## 0.1.0 (2026-11-30)


### ⚠ BREAKING CHANGES

* the code-graph category is renamed to code-search.

### Features

* add category and scope wizard ([354aead](https://github.com/bizwave-ai/setup-ai/commit/354aeadfabd1e05b37756ef1f56c25ba1d766750))
* add item catalog and installer types ([7e6f426](https://github.com/bizwave-ai/setup-ai/commit/7e6f42654e568f9e17af3c3051f3d50cabb3fc60))
* add plugin, file and external installers ([6aa34cf](https://github.com/bizwave-ai/setup-ai/commit/6aa34cf97ded74e02127f8fe126b41ede3dae905))
* add tester, code-story and anti-slop to engineering plugins ([a140513](https://github.com/bizwave-ai/setup-ai/commit/a140513fd41ede7692f5dcf40b1505b3292f541b))
* clean up after the CBM installer and load its MCP tools upfront ([7807ac2](https://github.com/bizwave-ai/setup-ai/commit/7807ac20f5be151c03e99336f1a9870947544e7c))
* set up ccs instances, Codex and oh-my-pi ([#1](https://github.com/bizwave-ai/setup-ai/issues/1)) ([25fc936](https://github.com/bizwave-ai/setup-ai/commit/25fc93631f43de59a1ee332860e22d74c8e294bf))


### Bug Fixes

* refuse project items in the home directory ([21d539c](https://github.com/bizwave-ai/setup-ai/commit/21d539c9321afc54c2438af918874777112b7db9))
* release 0.1.0 first and tag as v&lt;version&gt; ([#4](https://github.com/bizwave-ai/setup-ai/issues/4)) ([01ad2fe](https://github.com/bizwave-ai/setup-ai/commit/01ad2fe20454804a63b2bc8c3a1c5cdf1e85b854))
