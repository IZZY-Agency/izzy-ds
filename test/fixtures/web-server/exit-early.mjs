// test input: a server command that dies at once, with a stderr line
console.error('boom: cannot start');
process.exit(3);
