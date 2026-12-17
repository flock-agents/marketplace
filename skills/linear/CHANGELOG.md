# Changelog

## 1.0.4-beta.1

- The instructions, messages and errors the agent reads use no long dashes: a colon, comma, full stop or parentheses instead.

## 1.0.3

- The instructions call the skill with the run_skill tool (function the command, params `_args`), not a curl to skill-exec on a fixed localhost port.
