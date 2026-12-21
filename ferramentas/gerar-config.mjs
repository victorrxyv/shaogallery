// Cria scripts/config.js com a chave do Firebase a partir da variável de ambiente
// FIREBASE_API_KEY. Roda na publicação: no GitHub Actions (segredo do repositório)
// e na Vercel (variável de ambiente do projeto).
import { writeFileSync } from "node:fs";

const chave = process.env.FIREBASE_API_KEY;
if (!chave) {
  console.error("Falta a variável de ambiente FIREBASE_API_KEY.");
  process.exit(1);
}
writeFileSync(new URL("../scripts/config.js", import.meta.url),
  `export const FIREBASE_API_KEY = ${JSON.stringify(chave)};\n`);
console.log("scripts/config.js criado.");
