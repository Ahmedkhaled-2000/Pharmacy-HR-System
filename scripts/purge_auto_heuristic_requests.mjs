import fs from 'fs';

const stateFile = 'full_state.json';
if (fs.existsSync(stateFile)) {
  const state = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
  const originalCount = (state.requests || []).length;
  
  state.requests = (state.requests || []).filter(r => {
    if (!r) return false;
    const isAutoHeuristic = r.type === 'device_punch_mapping' || 
                            r.type === 'تعديل بصمه جهاز البصمه' || 
                            r.type === 'تعديل بصمة جهاز البصمة' || 
                            (r.id && String(r.id).startsWith('req_dev_punch_'));
    return !isAutoHeuristic;
  });

  const purgedCount = originalCount - state.requests.length;
  fs.writeFileSync(stateFile, JSON.stringify(state, null, 2), 'utf8');
  console.log(`Purged ${purgedCount} auto-heuristic requests from ${stateFile}. Remaining requests: ${state.requests.length}`);
} else {
  console.log(`${stateFile} does not exist`);
}
