// Self-signed TLS certificate for the HTTPS twin of the hub (server.js startSecure). Phones
// accept it once ("Show details → visit this website"); after that the page is a secure
// context and may use the microphone for Butz. Made with PowerShell's New-SelfSignedCertificate,
// exported to a PFX in userData and removed from the Windows certificate store again.
//
// Apple refuses server certificates valid for more than 825 days or without serverAuth / SAN,
// even when the user accepts them, so the certificate follows those rules and is renewed early.

const { execFile } = require("node:child_process");
const crypto = require("node:crypto");
const fs = require("node:fs");

const RENEW_AFTER_DAYS = 700;

async function loadCert(file, addresses) {
  const meta = `${file}.json`;
  try {
    const { passphrase, created, ips } = JSON.parse(fs.readFileSync(meta, "utf8"));
    const fresh = Date.now() - created < RENEW_AFTER_DAYS * 86400000;
    // New LAN address: make a new certificate so its SAN still names this PC
    const sameIps = addresses.every((a) => ips.includes(a));
    if (fresh && sameIps && fs.existsSync(file)) return { pfx: fs.readFileSync(file), passphrase };
  } catch {}
  if (process.platform !== "win32") throw new Error("HTTPS certificate: Windows only");
  const passphrase = crypto.randomBytes(12).toString("hex");
  const san = ["DNS=localhost", "DNS=handshake.local", "IPAddress=127.0.0.1", ...addresses.map((a) => `IPAddress=${a}`)].join("&");
  const script = [
    `$c = New-SelfSignedCertificate -Subject 'CN=Handshake' -FriendlyName 'Handshake' -CertStoreLocation Cert:\\CurrentUser\\My`,
    `-KeyAlgorithm RSA -KeyLength 2048 -HashAlgorithm SHA256 -KeyExportPolicy Exportable -NotAfter (Get-Date).AddDays(800)`,
    `-TextExtension @('2.5.29.17={text}${san}', '2.5.29.37={text}1.3.6.1.5.5.7.3.1');`,
    `Export-PfxCertificate -Cert $c -FilePath '${file.replace(/'/g, "''")}' -Password (ConvertTo-SecureString '${passphrase}' -Force -AsPlainText) | Out-Null;`,
    `Remove-Item ('Cert:\\CurrentUser\\My\\' + $c.Thumbprint)`,
  ].join(" ");
  await new Promise((resolve, reject) =>
    execFile("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], { windowsHide: true, timeout: 30000 }, (err, _out, stderr) =>
      err ? reject(new Error(stderr.trim() || err.message)) : resolve(),
    ),
  );
  fs.writeFileSync(meta, JSON.stringify({ passphrase, created: Date.now(), ips: addresses }));
  return { pfx: fs.readFileSync(file), passphrase };
}

module.exports = { loadCert };
