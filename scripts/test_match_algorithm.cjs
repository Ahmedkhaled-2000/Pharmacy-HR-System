const { execSync } = require('child_process');

const remoteScript = `
const pg = require('pg');
const db = new pg.Pool({
  host: process.env.POSTGRES_HOST || 'postgres',
  port: parseInt(process.env.POSTGRES_PORT || '5432', 10),
  user: process.env.POSTGRES_USER || 'postgres',
  password: process.env.POSTGRES_PASSWORD || 'postgres_hr_2026_super_secure',
  database: process.env.POSTGRES_DB || 'postgres'
});

function normalizeArabic(str = '') {
  return str
    .replace(/[أإآ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .replace(/[\u064B-\u0652]/g, '') // remove tashkeel
    .toLowerCase();
}

function cleanTokens(name = '') {
  const stopWords = new Set([
    'tab', 'tabs', 'cap', 'caps', 'syr', 'susp', 'amp', 'amps', 'vial', 'vials',
    'cream', 'oint', 'drops', 'gel', 'sol', 'sachets', 'lotion', 'spray',
    'قرص', 'اقراص', 'كبسول', 'كبسولات', 'شراب', 'امبول', 'امبولات', 'حقن', 'فيال', 'مرهم', 'كريم', 'نقط',
    '100mg', '200mg', '250mg', '500mg', '1gm', '100ml', '150ml', '200ml', '20t', '30t', '24t', '14t', '10t'
  ]);
  const cleaned = name.replace(/[\\/\\-_,.()]/g, ' ').toLowerCase();
  const words = cleaned.split(/\\s+/).filter(w => w.length >= 2 && !stopWords.has(w));
  return words;
}

async function matchMed(rawName, barcode) {
  if (barcode) {
    const bRes = await db.query(
      "SELECT id, trade_name_ar, trade_name_en, COALESCE(gtin_barcode, barcode) as barcode, public_price FROM public.outstock_medications WHERE gtin_barcode = $1 OR barcode = $1 LIMIT 1",
      [barcode.trim()]
    );
    if (bRes.rows.length > 0) return { method: 'BARCODE', med: bRes.rows[0] };
  }

  const tokens = cleanTokens(rawName);
  if (tokens.length >= 2) {
    const t0 = tokens[0];
    const t1 = tokens[1];
    const tokRes = await db.query(
      \`SELECT id, trade_name_ar, trade_name_en, COALESCE(gtin_barcode, barcode) as barcode, public_price
       FROM public.outstock_medications
       WHERE (search_normalized ILIKE $1 AND search_normalized ILIKE $2)
          OR (LOWER(trade_name_en) ILIKE $1 AND LOWER(trade_name_en) ILIKE $2)
          OR (LOWER(trade_name_ar) ILIKE $1 AND LOWER(trade_name_ar) ILIKE $2)
       ORDER BY LENGTH(COALESCE(trade_name_en, trade_name_ar)) ASC LIMIT 1\`,
      [\`%\${t0}%\`, \`%\${t1}%\`]
    );
    if (tokRes.rows.length > 0) return { method: 'TOKENS_2', med: tokRes.rows[0] };
  }

  if (tokens.length >= 1) {
    const t0 = tokens[0];
    const oneRes = await db.query(
      \`SELECT id, trade_name_ar, trade_name_en, COALESCE(gtin_barcode, barcode) as barcode, public_price
       FROM public.outstock_medications
       WHERE search_normalized ILIKE $1
          OR LOWER(trade_name_en) ILIKE $1
          OR LOWER(trade_name_ar) ILIKE $1
       ORDER BY LENGTH(COALESCE(trade_name_en, trade_name_ar)) ASC LIMIT 1\`,
      [\`%\${t0}%\`]
    );
    if (oneRes.rows.length > 0) return { method: 'TOKEN_1', med: oneRes.rows[0] };
  }

  return null;
}

async function test() {
  const tests = [
    { name: "PANADOL EXTRA 24 TAB", bar: "" },
    { name: "ABILIFY 5MG TABS", bar: "6222014002182" },
    { name: "ابيليفاي 5مجم", bar: "" },
    { name: "الترافيست 300 فيال", bar: "" },
    { name: "AUGMENTIN 1GM 14 TAB", bar: "" },
    { name: "CONGESTEAL 20 TAB", bar: "" }
  ];

  for (const t of tests) {
    const res = await matchMed(t.name, t.bar);
    console.log(\`Test: "\${t.name}" => \${res ? \`MATCHED [\${res.method}]: \${res.med.trade_name_ar} / \${res.med.trade_name_en}\` : 'NOT FOUND'}\`);
  }
  await db.end();
}
test();
`;

try {
  const b64 = Buffer.from(remoteScript).toString('base64');
  const cmd = `ssh -i vps-p-spark-1803.pem -o StrictHostKeyChecking=no admin@169.58.214.20 "sudo docker exec hr-backend-server node -e \\"eval(Buffer.from('${b64}', 'base64').toString('utf8'))\\""`;
  const out = execSync(cmd).toString();
  console.log(out);
} catch (e) {
  console.error(e.message);
}

