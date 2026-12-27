# Try @solidora/process

- `native.ts`: the production providers. They run the programs of the system.
- `deterministic.ts`: the test providers. They never start a program: the test says what each one does, and the output is the same on every run.
- `versions.ts`, `server.ts` and `greet.ts`: the application code both of them use.
- `greet-program.ts`: starts `greet.ts` as a real program.

Edit a file, then run it again in the terminal:

```bash
npm run native
npm run deterministic
```
