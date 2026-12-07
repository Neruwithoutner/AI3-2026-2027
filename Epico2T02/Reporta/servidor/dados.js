// Dados do servidor: em memória (Map), com cópia num ficheiro JSON lido no arranque.
//
//   dados/ocorrencias.json   as ocorrências e o contador versao
//   dados/fotografias/       a fotografia de cada ocorrência, à parte (<id>.jpg)

const fs = require('node:fs');
const path = require('node:path');

const PASTA = process.env.DADOS || path.join(__dirname, 'dados');
const FICHEIRO = path.join(PASTA, 'ocorrencias.json');
const PASTA_FOTOS = path.join(PASTA, 'fotografias');

const ocorrencias = new Map();   // id → ocorrência
let versao = 0;                  // contador que só cresce

function carregar() {
  fs.mkdirSync(PASTA_FOTOS, { recursive: true });
  if (!fs.existsSync(FICHEIRO)) return;
  const json = JSON.parse(fs.readFileSync(FICHEIRO, 'utf8'));
  versao = json.versao;
  for (const o of json.ocorrencias) ocorrencias.set(o.id, o);
}

function guardar() {
  const json = { versao, ocorrencias: [...ocorrencias.values()] };
  fs.writeFileSync(FICHEIRO, JSON.stringify(json, null, 2));
}

function proximaVersao() {
  versao += 1;
  return versao;
}

function guardarFotografia(id, bytes) {
  fs.writeFileSync(path.join(PASTA_FOTOS, `${id}.jpg`), bytes);
}

function caminhoFotografia(id) {
  return path.join(PASTA_FOTOS, `${id}.jpg`);
}

module.exports = { ocorrencias, carregar, guardar, proximaVersao, guardarFotografia, caminhoFotografia, FICHEIRO };
