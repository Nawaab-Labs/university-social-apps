import library from 'msrit-scraper'
import { runAdapter } from './adapter.js'

// stdout carries the protocol and nothing else.
void runAdapter((options) => library.scrape(options), process.stdin, process.stdout).then(() => process.exit(0))
