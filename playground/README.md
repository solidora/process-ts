# Try @solidora/process

- `native.ts`: the production provider. It runs the programs of the system.
- `deterministic.ts`: the test provider. It never starts a program: the test says what each one does, and the output is the same on every run.
- `versions.ts`: the application code both of them use.

Edit a file, then run it again in the terminal:

```bash
npm run native
npm run deterministic
```
