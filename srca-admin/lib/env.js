// Load settings from a local .env file, if there is one (development only).
// Real environment variables always win, so on Beanstalk the environment
// properties are used and no .env file is needed (or deployed: it's in
// .gitignore). Lines look like KEY=value; # starts a comment.

const fs = require('fs');
const path = require('path');

const file = path.join(__dirname, '..', '.env');
if (process.env.NODE_ENV !== 'production' && fs.existsSync(file)) {
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const match = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
    if (!match || line.trim().startsWith('#')) continue;
    const value = match[2].replace(/^(['"])(.*)\1$/, '$2');
    if (process.env[match[1]] === undefined && value !== '') process.env[match[1]] = value;
  }
}
