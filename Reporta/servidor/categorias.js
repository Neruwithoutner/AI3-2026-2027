// Categorias do Reporta e raio de deteção de duplicados (metros), como no enunciado.

const CATEGORIAS = Object.freeze([
  { codigo: 'buraco', nome: 'Buraco', descricao: 'Buraco, abatimento do pavimento, tampa de esgoto solta', raio: 15 },
  { codigo: 'semaforo', nome: 'Semáforo', descricao: 'Semáforo apagado, intermitente ou fora de tempo', raio: 40 },
  { codigo: 'iluminacao', nome: 'Iluminação', descricao: 'Candeeiro apagado ou intermitente', raio: 20 },
  { codigo: 'sinalizacao', nome: 'Sinalização', descricao: 'Sinal caído, rodado ou ilegível', raio: 20 },
  { codigo: 'outro', nome: 'Outro', descricao: 'Qualquer outro problema na via pública', raio: 10 }
].map(Object.freeze));

const RAIOS = new Map(CATEGORIAS.map((c) => [c.codigo, c.raio]));

module.exports = { CATEGORIAS, RAIOS };
