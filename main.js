#!/usr/bin/env node
'use strict';

// Command-line entry point. The work is in src/; the library API is in index.js.
process.exitCode = require('./src/cli').run(process.argv.slice(2));
