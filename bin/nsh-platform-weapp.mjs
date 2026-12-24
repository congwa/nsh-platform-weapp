#!/usr/bin/env node
import { main } from '../src/cli.mjs'

main(process.argv.slice(2)).then(
  (code) => {
    process.exitCode = code
  },
  (error) => {
    console.error(`错误：${error.message}`)
    process.exitCode = error.code > 0 ? error.code : 1
  },
)
