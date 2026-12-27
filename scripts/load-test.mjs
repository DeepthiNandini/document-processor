// Uploads 50 made-up orders at the same time and checks every result.
// Needs two environment variables: API_URL and API_KEY
const { API_URL, API_KEY } = process.env;
if (!API_URL || !API_KEY) {
  console.error('Set API_URL and API_KEY first');
  process.exit(1);
}

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const run = Date.now().toString(36).toUpperCase(); // makes the order numbers unique for each run

// Calls the API, and waits a moment if it says "too many requests"
const call = async (path = '', options = {}) => {
  for (let attempt = 1; attempt <= 10; attempt++) {
    const response = await fetch(API_URL + path, {
      ...options,
      headers: { 'x-api-key': API_KEY, 'Content-Type': 'application/json' },
    });
    if (response.status !== 429) {
      if (!response.ok) throw new Error(`API returned ${response.status}: ${await response.text()}`);
      return response.json();
    }
    await wait(1000);
  }
  throw new Error('The API kept saying "too many requests"');
};

// Each group: how many files, what is inside, and the result we expect
const good = (orderNumber) => ({ orderNumber, supplier: 'ABC', quantity: 5, date: '2026-12-27' });
const groups = [
  { count: 30, content: (n) => JSON.stringify(good(n)), status: 'PROCESSED', reason: null },
  { count: 5, content: (n) => JSON.stringify({ ...good(n), supplier: '' }), status: 'ON_HOLD', reason: 'Missing: supplier' },
  { count: 5, content: (n) => JSON.stringify({ ...good(n), quantity: undefined }), status: 'ON_HOLD', reason: 'Missing: quantity' },
  { count: 5, content: () => 'this is not json', status: 'ON_HOLD', reason: 'File is not valid JSON' },
  { count: 5, content: () => JSON.stringify(good('PO-OTHER')), status: 'ON_HOLD', reason: 'Wrong file: it is for order PO-OTHER' },
];
const files = groups
  .flatMap(({ count, ...group }) => Array(count).fill(group))
  .map((group, i) => ({ ...group, orderNumber: `TEST-${run}-${i + 1}` }));

console.log(`1. Creating ${files.length} records...`);
for (const file of files) {
  const body = JSON.stringify({ fileName: `${file.orderNumber}.json`, orderNumber: file.orderNumber });
  file.uploadUrl = (await call('', { method: 'POST', body })).uploadUrl;
}

console.log('2. Uploading all files at the same time...');
await Promise.all(
  files.map(async (file) => {
    const response = await fetch(file.uploadUrl, { method: 'PUT', body: file.content(file.orderNumber) });
    if (!response.ok) throw new Error(`Upload failed: ${response.status}`);
    file.uploadedAt = new Date(response.headers.get('date')).getTime();
  }),
);

console.log('3. Waiting for the results...');
await wait(5000);
const deadline = Date.now() + 3 * 60 * 1000;
for (const file of files) {
  do {
    file.result = await call(`/${file.orderNumber}`);
    if (file.result.status !== 'PENDING') break;
    await wait(1000);
  } while (Date.now() < deadline);
}

const correct = files.filter(
  ({ result, status, reason }) => result.status === status && (result.holdReason ?? null) === reason,
);
const seconds = files
  .filter(({ result }) => result.processedAt)
  .map(({ result, uploadedAt }) => (new Date(result.processedAt).getTime() - uploadedAt) / 1000);

console.log('\nRESULT');
console.log(`Correct result:  ${correct.length} of ${files.length}`);
console.log(`PROCESSED:       ${files.filter((f) => f.result.status === 'PROCESSED').length}`);
console.log(`ON_HOLD:         ${files.filter((f) => f.result.status === 'ON_HOLD').length}`);
if (seconds.length) {
  const average = seconds.reduce((a, b) => a + b, 0) / seconds.length;
  console.log(`Average time:    ${average.toFixed(1)} s from upload to result`);
  console.log(`Slowest:         ${Math.max(...seconds).toFixed(1)} s`);
}
for (const f of files.filter((f) => !correct.includes(f))) {
  console.log(`WRONG ${f.orderNumber}: expected ${f.status}, got ${f.result.status} ${f.result.holdReason ?? ''}`);
}
process.exitCode = correct.length === files.length ? 0 : 1;