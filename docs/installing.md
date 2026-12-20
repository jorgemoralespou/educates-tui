# Installing educates-tui

`educates-tui` runs as a native binary, which `npx tui build` compiles from
`app.ts`. Install it from a checkout of the repository on `main`:

```sh
npm ci
npm run install-binary
```

`install-binary` builds the binary as `./app` and installs it as
`~/.local/bin/educates-tui`, which has to be on the PATH. `install` writes
a temporary file and renames it over the one already there, so a copy that
is running keeps running. To update the binary after `main` moves on, run
the same two commands again.

The binary is built for the machine that builds it, and it needs `kubectl`
on the PATH when it runs. For development, `npm run dev` runs the app
under Node from the working tree, without a build.
