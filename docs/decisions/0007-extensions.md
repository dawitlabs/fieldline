# 0007 Extension contract

Status: accepted, 2027-01-01

## Decision
Extensions are trusted JavaScript objects installed per editor: `{id, version, apiVersion, shapes, tools, commands}`. Shape types must be namespaced `id:name`. Installation is all-or-nothing and refuses duplicates and other API versions. Registries are per editor, never module singletons. Uninstalling is refused while the board still contains the extension's elements. Documents containing unregistered types load them as inert `unknown` placeholders that keep the original type and data.

## Trust model
Extension code runs with page privileges. This is not a sandbox, and documents never load or execute extension code. An untrusted plugin sandbox is out of scope for 1.0.
