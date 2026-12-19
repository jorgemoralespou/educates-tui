#!/usr/bin/env node
import { runApp, text } from "tui"

runApp({
  view: (frame) => {
    text(frame, 0, 0, "Hello from tui")
    text(frame, 0, 2, "Press Ctrl+C to quit.", frame.theme.muted)
  },
})
