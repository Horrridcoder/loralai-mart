// Vercel only runs server code from a folder named api/ at the top of the project.
// The real backend is in backend/; this file just hands every request to it.
'use strict';
module.exports = require('../backend/vercel-handler.js');
