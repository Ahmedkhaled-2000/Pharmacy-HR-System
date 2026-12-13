async function check() {
  try {
    const resHealth = await fetch('https://pharmasystem.net/api/health');
    const healthJson = await resHealth.json();
    const resHtml = await fetch('https://pharmasystem.net/');
    const htmlText = await resHtml.text();
    const match = htmlText.match(/assets\/index-[^"]*/);
    console.log('✅ Primary Domain (pharmasystem.net):', {
      apiHealth: healthJson,
      activeBundle: match ? match[0] : 'unknown'
    });
  } catch (e) {
    console.error('❌ Primary Domain error:', e.message);
  }

  try {
    const resTemp = await fetch('https://169-58-214-20.sslip.io/api/health');
    const tempJson = await resTemp.json();
    console.log('✅ Transition Domain API (sslip.io):', {
      apiHealth: tempJson
    });
  } catch (e) {
    console.error('❌ Transition Domain API error:', e.message);
  }
}

check();
