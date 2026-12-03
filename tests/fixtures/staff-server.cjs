const { businesses } = require('../../srca-admin/lib/memory');

// Isolated examples for exercising all pillar filters in the local field app.
businesses.push(
  { id: 101, name: 'School supplies distribution', pillarId: 1, isActive: true },
  { id: 102, name: 'Village water station', pillarId: 2, isActive: true },
  { id: 103, name: 'Shave ice business', pillarId: 3, isActive: true },
);

require('../../srca-admin/server');
