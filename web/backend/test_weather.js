const https = require('https');

const apiKey = 'Sq2lcRLPdizdJcpRH';
const location = 'hangzhou';
const urlNow = `https://api.seniverse.com/v3/weather/now.json?key=${apiKey}&location=${location}&language=zh-Hans&unit=c`;
const urlDaily = `https://api.seniverse.com/v3/weather/daily.json?key=${apiKey}&location=${location}&language=zh-Hans&unit=c&start=0&days=3`;
const urlAir = `https://api.seniverse.com/v3/air/now.json?key=${apiKey}&location=${location}&language=zh-Hans`;

function fetchUrl(url) {
//...
    return new Promise((resolve, reject) => {
        https.get(url, (res) => {
            let data = '';
            res.on('data', chunk => data += chunk);
            res.on('end', () => resolve(JSON.parse(data)));
        }).on('error', reject);
    });
}

async function test() {
    try {
        const nowData = await fetchUrl(urlNow);
        console.log('--- NOW DATA ---');
        console.log(JSON.stringify(nowData, null, 2));

        const dailyData = await fetchUrl(urlDaily);
        console.log('--- DAILY DATA ---');
        console.log(JSON.stringify(dailyData, null, 2));

        const airData = await fetchUrl(urlAir);
        console.log('--- AIR DATA ---');
        console.log(JSON.stringify(airData, null, 2));

    } catch (e) {
        console.error(e);
    }
}

test();
