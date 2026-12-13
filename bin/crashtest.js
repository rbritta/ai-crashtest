#!/usr/bin/env node
'use strict';

require('../src/cli')
  .main()
  .then((code) => {
    process.exitCode = code;
  });
