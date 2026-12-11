// Uso: node scripts/sendManifestDelaySms.js <manifest_id> [--send] [--stage pn]
// Sin --send solo lista a quién se enviaría (dry-run).
const fs = require('fs')
const path = require('path')
const mysql = require('../Layers/nodejs/node_modules/mysql2/promise')
const creds = require('../commons/credentials.json')

const args = process.argv.slice(2)
const send = args.includes('--send')
const stageIdx = args.indexOf('--stage')
const stage = stageIdx >= 0 ? args[stageIdx + 1] : 'pn'
const manifestId = args.find((a, i) => !a.startsWith('--') && args[i - 1] !== '--stage')
if (!manifestId) throw new Error('Falta manifest_id')

const c = creds[stage]

// Todo console.log/error también se guarda en scripts/logs/manifest-<id>-<modo>-<fecha>.txt
const logDir = path.join(__dirname, 'logs')
fs.mkdirSync(logDir, { recursive: true })
const logFile = path.join(logDir, `manifest-${manifestId}-${send ? 'send' : 'dry'}-${new Date().toISOString().replace(/[:.]/g, '-')}.txt`)
for (const fn of ['log', 'error']) {
  const orig = console[fn]
  console[fn] = (...a) => {
    orig(...a)
    fs.appendFileSync(logFile, a.map(x => (typeof x === 'string' ? x : x instanceof Error ? x.stack : JSON.stringify(x))).join(' ') + '\n')
  }
}
const sleep = ms => new Promise(r => setTimeout(r, ms))
const buildMessage = tracking =>
  `Por retrasos de la aerolínea ajenos a nuestro control, tu paquete ${tracking} sigue en tránsito. Lamentamos las molestias.`

async function getToken() {
  const res = await fetch('https://prod.api.tigo.com/oauth/client_credential/accesstoken?grant_type=client_credentials', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Basic ${Buffer.from(`${c.tigoUsername}:${c.tigoPassword}`).toString('base64')}` },
  })
  const { access_token } = await res.json()
  if (!access_token) throw new Error('Api de tigo no responde.')
  return access_token
}

async function sendTigoSms(token, msisdn, body) {
  const res = await fetch(c.urlTigo, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      APIKey: c.ApiTipoKey,
      APISecret: c.ApiTigoSecret,
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ protocol: 'sms', shortcodeId: 'NowExpres', shortcodeType: 'pretty_code', msisdn, priority: 0, body }),
  })
  return res.text()
}

;(async () => {
  const conn = await mysql.createConnection({ host: c.dbHost, port: c.dbPort, user: c.dbUser, password: c.dbPassword, database: c.dbName })
  const [rows] = await conn.execute(
    `SELECT p.tracking, cl.client_id, cl.phone
     FROM paquetes p INNER JOIN clientes cl ON cl.client_id = p.client_id
     WHERE p.manifest_id = ?`,
    [manifestId]
  )
  await conn.end()
  console.log(`Log: ${logFile}`)
  console.log(`Manifest ${manifestId}: ${rows.length} paquetes (${send ? 'ENVIANDO' : 'dry-run, usa --send para enviar'})`)

  const token = send ? await getToken() : null
  for (const { tracking, client_id, phone } of rows) {
    if (!phone) {
      console.log(`SKIP sin teléfono: ${tracking} (${client_id})`)
      continue
    }
    const msisdn = String(phone).includes('+1') ? phone : `502${phone}`
    const body = buildMessage(tracking)
    if (!send) {
      console.log(`${msisdn} <- ${body}`)
      continue
    }
    try {
      console.log(msisdn, tracking, await sendTigoSms(token, msisdn, body))
    } catch (e) {
      console.log(`ERROR ${msisdn} ${tracking}`, e.message)
    }
    await sleep(2000) // mismo ritmo que sendSMSTigo
  }
})().catch(e => {
  console.error(e)
  process.exit(1)
})
