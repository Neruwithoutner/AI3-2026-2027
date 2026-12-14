# Reporta · Registo

| Sprint | Conteúdo | Estado |
| ------ | -------- | ------ |
| 1 | contrato `reporta.openapi.yaml`, esqueleto do servidor (rotas a `501`) e da PWA | concluído |
| 2 | servidor: as 8 rotas de `/v1`, deteção de duplicados, idempotência, persistência em JSON | concluído (secção «Sprint 2») |
| 3 | servidor em MongoDB (Mongoose); cliente offline-first: IndexedDB, cache, fila de saída, sincronização, formulário | concluído (secção «Sprint 3», no fim) |

---

## Execução

É preciso um **MongoDB** a correr: local, por exemplo `mongod --dbpath <pasta>`, ou no MongoDB Atlas.

```
cd servidor
npm install
cp .env.exemplo .env        # preencher MONGODB_URI e ADMIN_TOKEN (as variáveis de ensaio ficam vazias)
node --env-file=.env servidor.js
npm test                    # testes do servidor; usam um MongoDB em mongodb://127.0.0.1:27017 (ou MONGODB_URI_TESTES)
```

A aplicação fica em `http://localhost:3000/` e a API em `http://localhost:3000/v1`. Se o servidor não se conseguir ligar ao MongoDB, termina com uma mensagem a dizer porquê.

| Variável | Para que serve | Por omissão |
| -------- | -------------- | ----------- |
| `PORTO` | porto do servidor | `3000` |
| `MONGODB_URI` | ligação ao MongoDB, por exemplo `mongodb://127.0.0.1:27017/reporta` | obrigatória |
| `ADMIN_TOKEN` | valor esperado em `X-Admin-Token` (sem valor, o `PATCH` dá sempre `403`) | vazio |
| `SIMULAR_PERDA_RESPOSTA` | `1`: executa e guarda a operação e fecha a ligação sem responder, na 1.ª vez de cada chave | vazio (desligada) |
| `SIMULAR_503` | `n`: os próximos `n` `POST` recebem `503` com `Retry-After: 2`, sem efeitos | vazio (desligada) |


---

# Sprint 3 · Cliente offline-first e MongoDB

O cliente passou a ser offline-first: a página lê e escreve sempre em IndexedDB, e o service worker sincroniza com o servidor. No servidor, a memória e o ficheiro JSON deram lugar a MongoDB, acedido com Mongoose. O contrato não mudou e as respostas de todas as rotas `/v1` são iguais às do sprint 2: o T1–T7 dá os mesmos códigos, cabeçalhos e corpos, tirando os UUID.

## Servidor: MongoDB e Mongoose

- **Dependências:** `express` e `mongoose`, e mais nenhuma. A ligação vem de `MONGODB_URI`, documentada no `.env.exemplo`. Sem `MONGODB_URI`, ou se não conseguir ligar-se, o servidor termina com uma mensagem clara:

```
$ MONGODB_URI=mongodb://127.0.0.1:1/x node servidor.js
Erro: não foi possível ligar ao MongoDB em mongodb://127.0.0.1:1/x.
  connect ECONNREFUSED 127.0.0.1:1
  Confirme que o MongoDB está a correr e que MONGODB_URI está certo no .env.
```

- **Ficheiro JSON:** foi retirado, com o `dados.js` e a pasta `dados/`.

| Modelo (coleção) | Conteúdo | Índices |
| ---------------- | -------- | ------- |
| `Ocorrencia` (`ocorrencias`) | `_id` (UUID), `categoria`, `descricao`, `localizacao`, `temFotografia`, `estado`, `comunicacoes`, **`cidadaos`** (quem comunicou ou reforçou), `versao`, `criadaEm`, `atualizadaEm` | `{ categoria, estado }` para a procura de semelhantes; `{ cidadaos, versao }` para as alterações |
| `Fotografia` (`fotografias`) | `_id` = id da ocorrência, `dados` (Buffer JPEG), `tipo` | `_id` |
| `ChaveIdempotencia` (`chavesIdempotencia`) | `cidadao`, `chave`, `pedido` (caminho e corpo recebidos), `codigo`, `location`, `resposta`, `criadaEm` | **único** `{ cidadao, chave }`; **TTL** `{ criadaEm }` com `expireAfterSeconds: 86400` |
| `Contador` (`contadores`) | `{ _id: 'versao', valor }` | `_id` |

Índices criados no arranque (`Model.init()`), tal como lidos do MongoDB:

```
ocorrencias         [{"key":{"_id":1}},{"key":{"categoria":1,"estado":1}},{"key":{"cidadaos":1,"versao":1}}]
chavesIdempotencia  [{"key":{"_id":1}},{"key":{"criadaEm":1},"expireAfterSeconds":86400},{"key":{"cidadao":1,"chave":1},"unique":true}]
```

- **Resposta no esquema do contrato:** a lista `cidadaos` nunca sai na API. A função `paraApi()`, também usada como `toJSON` do esquema, converte o documento para o esquema `Ocorrencia` do contrato: `_id` passa a `id`, as datas passam a ISO e `cidadaos` fica de fora.
- **`versao`:** `proximaVersao()` faz um único `findOneAndUpdate({ _id: 'versao' }, { $inc: { valor: 1 } }, { upsert: true, returnDocument: 'after' })`. Nunca se lê, soma e grava. Cada alteração recebe a versão **depois** de feita, e grava-se com `$max`, para a `versao` de uma ocorrência nunca descer, mesmo que duas alterações terminem por ordem diferente.
- **`procurarSemelhantes(categoria, localizacao, excluir, candidatas)`:** continua pura. O servidor lê da base as candidatas da categoria que não estão resolvidas (`find({ categoria, estado: { $ne: 'resolvida' } })`, que usa o índice `{ categoria, estado }`). A função decide com `distanciaEmMetros` e o raio.
- **Reforço numa única operação atómica:**

```js
Ocorrencia.updateOne(
  { _id: id, estado: { $ne: 'resolvida' }, cidadaos: { $ne: cidadao } },
  { $inc: { comunicacoes: 1 }, $addToSet: { cidadaos: cidadao } })
```

Se modificou um documento, o resultado é `reforcada`. Se não modificou, lê-se o documento: se não existe, é `404`; se está resolvida, é `410`; caso contrário, o cidadão já constava e é `ja-comunicada`. As duas condições e as duas alterações correm numa só operação, por isso dois reforços simultâneos do mesmo cidadão nunca sobem o contador duas vezes.
- **Idempotência:** a chave é guardada em `ChaveIdempotencia` **só depois** de a operação ter sucesso. Se a escrita falhar com o código **11000** (chave duplicada), outro pedido com a mesma chave terminou primeiro, e este é tratado como uma repetição: devolve a resposta guardada, com `Idempotent-Replayed: true`, ou `409` se o corpo for outro.

## Antes de avançar (4.2), de novo

No sprint 2 não havia nenhum `await` entre a procura e a escrita, e a garantia vinha do Node correr numa só thread. Com MongoDB, há `await` em `find`, `create` e `updateOne`. O pedido da Ana pode parar à espera da base enquanto o do Bruno faz a sua procura, e nenhum vê o outro.

**Experiência:** desligámos a fila numa cópia do servidor (`emSerie(chave, tarefa) { return tarefa(); }`) e enviámos os mesmos pedidos com `curl` em paralelo:

| Ensaio | Sem a fila | Com a fila |
| ------ | ---------- | ---------- |
| 2 `POST` simultâneos do mesmo buraco, 2 cidadãos | `201 201` → **2 ocorrências** (1 e 1 comunicação) | `201 200` → **1 ocorrência, `comunicacoes = 2`** |
| 10 `POST` simultâneos do mesmo problema, 10 cidadãos | **4 ocorrências** (9, 1, 1, 1) | **1 ocorrência, `comunicacoes = 10`** |

**Solução:** uma **fila de promessas por categoria** (`fila.js`). A secção «procurar → decidir → escrever» do `POST /v1/ocorrencias` corre dentro de `emSerie(categoria, …)`. Cada tarefa só começa quando a anterior da mesma categoria terminar, com sucesso ou com erro.

```
  categoria buraco:   [Ana: find → nenhuma → create] ──► [Bruno: find → a da Ana → updateOne (+1)]
  categoria semaforo: [Carla: find → … ]   (corre em paralelo: categorias diferentes nunca são a mesma ocorrência)
```

Porque esta solução:
- **Chega:** duas comunicações só podem ser a mesma ocorrência se forem da mesma categoria, por isso basta serializar dentro de cada categoria. As outras categorias não esperam.
- **Não precisa de dependências nem de configuração:** é uma `Map` de promessas no próprio servidor.
- **O reforço direto (`/reforcos`) não precisa da fila**, porque é uma única operação atómica.

**Limitação:** a fila vive no processo Node. Com vários processos ou servidores, deixaria de bastar. Seria preciso um *lock* na base, ou transações. Para este trabalho há um só servidor.

**Resultado:** dois `POST` simultâneos dão uma ocorrência com `comunicacoes = 2`. Confirmado com `curl` e no teste 15 do `npm test`.

## Testes T1 a T7 (4.7), com MongoDB

Corremos os mesmos comandos contra o servidor do sprint 3 (MongoDB) e o do sprint 2 (JSON). As duas saídas são **iguais**: os mesmos códigos, os mesmos cabeçalhos e os mesmos corpos, tirando os UUID.

| # | Pedido | Resultado (sprint 3 = sprint 2) |
| - | ------ | ------------------------------- |
| T1 | Ana, buraco em (40.2810, -7.5040) | `201`, `criada`, `comunicacoes: 1`, `versao: 1` |
| T2 | Bruno, 8 m ao lado, com `Idempotency-Key` | `200`, `reforcada`, o mesmo `id`/`Location`, `comunicacoes: 2` |
| T3 | Bruno outra vez, outra chave | `200`, `ja-comunicada`, `comunicacoes: 2` |
| T4 | Carla, 8 m ao lado, `semaforo` | `201`, `criada` (outra ocorrência) |
| T5 | T2 repetido com a mesma chave; depois a mesma chave com outra descrição | `200` com `Idempotent-Replayed: true` e `comunicacoes: 2`; `409` |
| T6 | `PATCH` da de T1 para `resolvida`; `POST …/reforcos` como Carla | `200`, `estado: resolvida`, `versao: 4`; `410` |
| T7 | `alteracoes?desde=0` como Bruno; depois `?desde=4` | `200` com a ocorrência de T1 (resolvida), `cursor: 4`; `200` `{"alteracoes":[],"cursor":4}` |

**Outras verificações do servidor:**

- `npm test`: **17/17** testes. Aos 14 do sprint 2 juntam-se 3 de concorrência. O teste 14 confirma ainda que, depois de reiniciar, os dados continuam, uma repetição com uma chave anterior dá `Idempotent-Replayed: true` (a chave está no MongoDB) e o contador `versao` continua.
- **Reforços simultâneos do mesmo cidadão:** 5 pedidos em paralelo deram `reforcada` uma vez e `ja-comunicada` quatro vezes. O contador subiu 1.
- **Versões:** 20 alterações simultâneas de ocorrências diferentes receberam 20 `versao` diferentes. Num reforço de 20 cidadãos em paralelo à mesma ocorrência, o contador subiu exatamente 20.
- **Mesma chave ao mesmo tempo:** dois pedidos com a mesma `Idempotency-Key` dão um só efeito. O segundo a gravar a chave recebe o erro 11000 e responde como repetição.
- `SIMULAR_PERDA_RESPOSTA` e `SIMULAR_503`: o mesmo comportamento do sprint 2 (testes 12 e 13 e cenários f e g).
- **Contrato:** 29 pedidos reais validados contra o `reporta.openapi.yaml`, com 29 respostas conformes.

## Cliente

### IndexedDB `reporta-bd` (4.3)

| Loja | Chave | Índice | Conteúdo |
| ---- | ----- | ------ | -------- |
| `ocorrencias` | `id` | `porEstado` | `Ocorrencia` recebidas do servidor (das comunicações deste cidadão) |
| `pendentes` | `idLocal` (autoIncrement) | `porCidadao` | `tipo` (`ocorrencia` ou `reforco`), `pedido`, `fotografia` (**Blob**), `chave` (Idempotency-Key), `cidadao`, `criadaEm`, `tentativas`, `ultimaTentativa`, `erro`, `codigoErro`, `resumo` |
| `minhas` | `idLocal` | `porOcorrencia` | o resultado de cada pendente enviada: `ocorrenciaId`, `resultado`, `enviadaEm` |
| `meta` | `chave` | — | `cidadao` (UUID gerado com `crypto.randomUUID()` na 1.ª utilização), `categorias`, `cursor:<cidadao>` |

- `bd.js` é um script clássico, sem `window`, `document` nem `localStorage`. A página carrega-o com `<script src="/bd.js">` e o service worker com `importScripts('/bd.js')`. As funções ficam em `self.bd`.
- **Funções:** `obterCidadao`, `acrescentarPendente(dados, cidadao)` (gera a chave no momento da criação), `lerPendentesDe(cidadao)`, `registarTentativa(idLocal)`, `marcarErro(idLocal, mensagem)`, `confirmarPendente(idLocal, resultado, ocorrencia)`, `aplicarAlteracoes(cidadao, alteracoes, cursor)`, entre outras. Todas resolvem no **`complete` da transação**, e não no `success` do pedido.
- **Fotografia:** é guardada na pendente como **Blob** (no ensaio, `Blob image/jpeg 251 KB`). Só é convertida em data URL pelo service worker, no momento do envio.

### Sequência de escritas quando uma pendente é fundida numa ocorrência que já existia

Cenário (d): a pendente `idLocal = 1` foi criada sem rede e, quando chega, o servidor junta-a à ocorrência `1ea0379b`, que já existia. Essa ocorrência pode já estar na loja `ocorrencias` (por exemplo, se o cidadão a tivesse reforçado antes); o `put` acrescenta-a ou substitui-a pela versão nova. O servidor responde `200 reforcada` com a ocorrência atualizada. `confirmarPendente` abre **uma** transação sobre `pendentes`, `minhas` e `ocorrencias` e faz, por esta ordem:

1. `pendentes.delete(1)`: a pendente sai da fila;
2. `minhas.put({ idLocal: 1, ocorrenciaId: '1ea0379b…', resultado: 'reforcada', enviadaEm })`: o registo local passa a apontar para a ocorrência que já existia (nunca teve id próprio no servidor);
3. `ocorrencias.put(ocorrencia)`: a ocorrência fica com o contador atualizado (`comunicacoes: 3`).

**Porque tem de ser uma única transação:** se o browser fechasse entre as escritas, podia ficar:
- a pendente apagada sem nada em `minhas`: a comunicação desaparecia da vista;
- `minhas` gravado com a pendente ainda na fila: seria enviada outra vez (sem duplicar, graças à chave) e apareceria duas vezes;
- `minhas` a apontar para uma ocorrência que não está em `ocorrencias`: «Juntada à n.º …» sem contador nem estado.

Numa transação, ou ficam as três escritas ou nenhuma. Pela mesma razão, `aplicarAlteracoes` grava as ocorrências e o novo cursor na mesma transação: um cursor avançado sem as ocorrências faria perdê-las para sempre.

### Service worker e cache (4.4)

| Pedido | Estratégia |
| ------ | ---------- |
| interface: `/`, `index.html`, CSS, JS, manifesto, ícones, Leaflet (`vendor/leaflet/`) | pré-carregada no `install` na cache **`interface-v1`**; **cache-first** |
| `/v1/…` | sem `respondWith`: vai sempre à rede e **nunca** entra na Cache API |
| mosaicos `tile.openstreetmap.org` | **network-only** (sem `respondWith`) |

- No `activate`, as caches com outro nome são apagadas e o service worker passa a controlar as páginas abertas (`clients.claim()`).
- O Leaflet está dentro do projeto (`public/vendor/leaflet/`, versão 1.9.4) para a aplicação abrir sem rede. Sem rede, só os mosaicos falham, e o formulário mostra «Sem rede, o mapa não está disponível…».

Cache Storage depois dos ensaios (Chromium):

```
interface-v1: /, /index.html, /estilos.css, /app.js, /formulario.js, /bd.js, /sincronizacao.js, /manifest.webmanifest,
              /icones/icone-192.png, /icones/icone-512.png, /vendor/leaflet/leaflet.js, /vendor/leaflet/leaflet.css,
              /vendor/leaflet/images/marker-icon.png, /vendor/leaflet/images/marker-icon-2x.png, /vendor/leaflet/images/marker-shadow.png
```

Nenhuma resposta de `/v1/` está na Cache API. No Chromium, `Page.getInstallabilityErrors` não devolve nenhum erro, por isso a aplicação é instalável.

### Fila de saída e sincronização (4.4)

`executarSincronizacao()` (`sincronizacao.js`, no service worker):

1. **Push:** envia as pendentes do cidadão, uma de cada vez, por ordem de `idLocal`. Antes de cada envio faz `registarTentativa`, e cada pendente leva a sua `Idempotency-Key` e `X-Cidadao`.

| Resposta | O que faz |
| -------- | --------- |
| `201` / `200` | `confirmarPendente` |
| `400`, `404`, `409`, `410` | `marcarErro` (com o código) e passa à seguinte |
| `401` | pára sem erro (`{ tipo: 'nao-identificado' }`) |
| `5xx` ou falha de rede | pára com erro (`erro-servidor` / `sem-rede`); **nada é apagado** |

2. **Pull:** com a fila vazia, faz `GET /v1/ocorrencias/alteracoes?desde=<cursor>` e `aplicarAlteracoes`.
3. **Resultado:** devolve `{ tipo: 'sincronizado', criadas, reforcadas, recusadas, recebidas, porEnviar }`.

No `sw.js`:
- **Evento `sync`** com a etiqueta `sincronizar-reporta`: corre dentro de `waitUntil`; uma rejeição (rede ou 5xx) faz o browser repetir.
- **Mensagem `{ tipo: 'sincronizar' }`:** corre a mesma sincronização.
- **`emCurso`:** impede duas sincronizações em simultâneo.
- **Aviso às páginas:** o resultado vai para todas as páginas abertas por `postMessage`, a partir de `clients.matchAll`.

### Página (4.5)

- **Formulário:**
  - categoria;
  - descrição de 10 a 500 caracteres, com contador;
  - fotografia opcional (`<input type="file" accept="image/*" capture="environment">`), reduzida num canvas até caber em 300 KB (no ensaio, 1441 KB passaram a 251 KB);
  - localização com `navigator.geolocation` e `enableHighAccuracy`.

  A validação corre antes de gravar.
- **Precisão:** a página mostra a precisão e avisa quando é pior do que o raio da categoria. Com rede, mostra o mapa (Leaflet com OpenStreetMap) com um marcador que se arrasta para ajustar o ponto. Sem rede, o mapa não aparece e o formulário continua utilizável.
- **Candidatas:** com ligação, a página pede `GET /v1/ocorrencias/semelhantes` antes de gravar, com 3 s no máximo (`AbortController`). Cada candidata aparece com fotografia, categoria, distância, número de comunicações e estado, e com os botões «É esta» e «É outra».
  - «É esta» grava uma pendente de `reforco`.
  - «É outra» afasta essa candidata. Quando não sobra nenhuma, grava uma pendente de `ocorrencia` com as recusadas em `recusadas`.
  - Sem ligação, ou sem resposta em 3 s, grava diretamente uma pendente de `ocorrencia`.
- **Envios:** a página **nunca** envia `POST`. Grava em IndexedDB e chama `pedirSync()`.
- **`pedirSync()`:** usa `sync.register('sincronizar-reporta')` quando existe; senão (plano B), envia `{ tipo: 'sincronizar' }` ao service worker. É chamada ao arrancar, no evento `online`, quando o separador volta a ficar visível, depois de cada nova pendente e no botão «Sincronizar».
- **Plano B:** numa falha, a página volta a pedir depois de `tempoDeEspera(falhas)` (Anexo). Só há um agendamento de cada vez, e um `sincronizado` repõe `falhas = 0`.
- **Vista «As minhas comunicações»:** junta `pendentes`, `minhas` e `ocorrencias`, e atualiza-se a cada mensagem do service worker, sem recarregar. Mostra:
  - «⏳ Por enviar (n tentativas)»;
  - «✓ Criada — n.º …»;
  - «🔗 Juntada à n.º … (n comunicações)»;
  - «↺ Já tinha comunicado»;
  - «⚠ Erro: …»;
  - o estado atual da ocorrência.

  Como o contrato não tem um número legível, o «n.º» são os 8 primeiros caracteres do `id`. Cada estado tem símbolo, texto e contorno próprios (tracejado nas pendentes), por isso não depende só da cor.
- **410 num reforço:** a pendente fica com «Erro» e os botões **«Comunicar como nova»** e «Descartar».

## Cenários no browser (4.7)

**Como foram feitos:** em Chromium com janela (Playwright), com a permissão `background-sync`, a geolocalização simulada em Viseu e um MongoDB local. Os pedidos ao servidor ficaram registados com a hora e a chave de cada um.
- **«Firefox»:** o Playwright deste ambiente só tem Chromium. O comportamento do Firefox foi reproduzido retirando `ServiceWorkerRegistration.prototype.sync` (`'sync' in registo` dá `false`, como no Firefox), o que obriga ao plano B. **Os cenários (c), (d) e (g) devem ser repetidos num Firefox real.**
- **Capturas:** as que estão em `capturas/` são da página. As capturas das DevTools (Application → IndexedDB, Cache Storage e Background services) devem ser tiradas no vosso Chrome.
- **Mapa:** neste ambiente não havia acesso a `tile.openstreetmap.org`, por isso o mapa aparece cinzento nas capturas. No vosso computador, os mosaicos carregam.

| Cenário | O que se observou | Capturas |
| ------- | ----------------- | -------- |
| (a) instalar, modo avião, comunicar com fotografia | instalável (0 erros de instalabilidade). Recarregada sem rede, a aplicação abre inteira a partir de `interface-v1`. Sem rede, o mapa é substituído pelo aviso. Fotografia de 1441 KB reduzida a 251 KB e guardada como Blob na pendente, com a `chave`. A lista mostra logo **«⏳ Por enviar»**. Com a rede de volta: `sync` Registered → Dispatched → Completed, `POST` `201`, e a vista passa a «✓ Criada — n.º …» sem recarregar | `a-abre-offline.png`, `a-por-enviar.png`, `a-criada.png` |
| (b) sem rede, fechar a aplicação, ligar a rede | pendente «Por enviar» e etiqueta `sincronizar-reporta` registada. A página foi fechada e ficou só `about:blank`. Ao ligar a rede, o servidor registou `POST /ocorrencias → 201` e o pull `alteracoes?desde=0 → 200`, feitos pelo service worker **sem nenhuma página da aplicação aberta** | — (registo do servidor) |
| (c) «Firefox», outro cidadão, com rede | `'sync' in registo` = `false` (plano B). A candidata aparece com fotografia, «Buraco · a 8 m», «1 comunicação». «É esta» faz `POST …/reforcos → 201`, e a vista mostra «🔗 Juntada à n.º 1ea0379b (2 comunicações)» | `c0-formulario.png`, `c1-candidata.png`, `c2-juntada.png` |
| (d) como (c), sem rede | sem rede não há candidatas, por isso gravou uma pendente de `ocorrencia` (a tentativa do plano B falhou e mostrou «Por enviar (1 tentativa)»). Com rede: o servidor juntou-a à `1ea0379b`, e a vista passou a «🔗 Juntada à n.º 1ea0379b (3 comunicações)». Em IndexedDB: `pendentes` vazia; `minhas` = `{ idLocal: 1, ocorrenciaId: '1ea0379b…', resultado: 'reforcada' }`; `ocorrencias` com `comunicacoes: 3` | `d1-por-enviar.png`, `d2-juntada.png`, `d3-indexeddb.png` |
| (e) «É outra» | perante a candidata, «É outra» gravou uma pendente com `recusadas: [1ea0379b…]`. O servidor criou uma ocorrência nova (`201`, «✓ Criada»); no servidor ficaram 2 ocorrências (3 e 1 comunicações) | `e-e-outra.png` |
| (f) `SIMULAR_PERDA_RESPOSTA=1`, reforço | o servidor registou duas tentativas com a **mesma chave**: a 1.ª «ligação fechada sem resposta» e a 2.ª `201 (Idempotent-Replayed)` 3 ms depois. A repetição foi feita pelo próprio Chromium, que repete um `POST` cuja ligação reutilizada (*keep-alive*) é fechada. O contador ficou em **2** (subiu uma vez) | `f-perda-resposta.png` |
| (g) «Firefox», `SIMULAR_503=3` | tentativas às 21:51:05.13, 06.29, 08.71 e 13.12 (`503`, `503`, `503`, `201`), sempre com a mesma chave. Intervalos de **1,16 s, 2,42 s e 4,42 s**, dentro de `tempoDeEspera` (1 s, 2 s e 4 s, ±30 %: [0,7–1,3], [1,4–2,6], [2,8–5,2]) | `g-503-criada.png` |
| (h) `PATCH` para `resolvida` | antes: «Estado atual: aberta». Depois do `PATCH` (`200`), ao voltar ao separador (`visibilitychange`), a vista mostra «Estado atual: resolvida», com 0 navegações da página | `h1-aberta.png`, `h2-resolvida.png` |
| (i) reforço sem rede de uma ocorrência resolvida | com rede apareceu a candidata; sem rede, «É esta» gravou o reforço («⏳ Por enviar»). Entretanto o `PATCH` resolveu a ocorrência. Com rede: `POST …/reforcos → 410`, e a vista mostra «⚠ Erro: A ocorrência já foi resolvida…» com **«Comunicar como nova»**. Ao carregar nesse botão, nasce uma pendente de `ocorrencia`, que dá «✓ Criada» | `i1-410.png`, `i2-nova.png` |
| (extra) erro 400 na pendente do meio | três pendentes sem rede, a do meio com descrição «Curto». Ao sincronizar: `201`, `400`, `201`. A do meio fica com «⚠ Erro…» e as outras duas são enviadas | `x-erro-na-do-meio.png` |

**Falhas nunca apagam pendentes:** em (d), (g) e no extra, uma falha de rede ou um `5xx` deixou a pendente na fila, com a mesma chave e o contador de tentativas a subir. Um `400` ou `410` marca-a com erro e a sincronização passa à seguinte.

![(a) Por enviar](capturas/a-por-enviar.png)
![(c) Candidata](capturas/c1-candidata.png)
![(d) IndexedDB depois da fusão](capturas/d3-indexeddb.png)
![(i) 410 com ação](capturas/i1-410.png)

### Tabela de gatilhos

| Gatilho | Chrome | Firefox | Quem sincroniza | Resultado no servidor |
| ------- | ------ | ------- | --------------- | --------------------- |
| comunicação com rede, sem semelhantes | `sync.register` e o evento `sync` dispara de imediato | mensagem `sincronizar`, sincronização imediata | service worker | `POST /ocorrencias` → `201 criada` |
| comunicação com rede, «É esta» | pendente de `reforco` e `sync` imediato | pendente de `reforco` e mensagem | service worker | `POST /ocorrencias/{id}/reforcos` → `201 reforcada` (ou `200 ja-comunicada`) |
| comunicação sem rede, com semelhante no servidor | etiqueta registada; o `sync` dispara quando a rede volta | `sem-rede`; nova tentativa com `tempoDeEspera` e no evento `online` | service worker | `POST /ocorrencias` → `200 reforcada`: a pendente fica «Juntada à n.º …» |
| a rede volta com a aplicação fechada | o browser acorda o service worker e dispara `sync` (b) | nada: espera pela próxima abertura da aplicação | service worker (Chrome); ninguém (Firefox) | `201` (Chrome); nada até a aplicação abrir (Firefox) |
| `503` do servidor | `erro-servidor`, promessa rejeitada; o browser repete mais tarde (minutos) | `erro-servidor`; a página repete com `tempoDeEspera`: cerca de 1 s, 2 s, 4 s… (g) | service worker (a pedido do browser ou da página) | `503` sem efeitos; depois `201` com a mesma chave |
| `410` num reforço | a pendente fica com «Erro» e a sincronização continua; promessa resolvida | o mesmo | service worker | `410`, sem alterações; «Comunicar como nova» gera depois um `POST /ocorrencias` |

## Critérios de aceitação

| Critério | Evidência |
| -------- | --------- |
| Arranca com `npm install` e `node --env-file=.env servidor.js` ligado a `MONGODB_URI`; só `express` e `mongoose`; sem ficheiro JSON | `package.json`; mensagem de erro sem MongoDB; `dados.js` e `dados/` retirados |
| T1–T7 iguais ao sprint 2; os dados sobrevivem a um reinício | tabela T1–T7 (saídas iguais); teste 14 |
| Dois `POST` simultâneos → uma ocorrência com `comunicacoes = 2` | `curl` em paralelo: `201 200`, 1 ocorrência; teste 15 |
| Reforços simultâneos do mesmo cidadão sobem uma vez; nunca a mesma `versao` | 5 em paralelo: 1 `reforcada` e 4 `ja-comunicada`; 20 versões diferentes; teste 16 |
| Chaves na coleção própria, TTL 24 h; repetição depois de reiniciar → `Idempotent-Replayed` | índices de `chavesIdempotencia`; teste 14 |
| Instala-se, abre em modo avião, comunica com fotografia e localização → «Por enviar» | cenário (a) |
| Nenhuma resposta de `/v1/` na Cache API | lista de `interface-v1` |
| Aplicação fechada: chega ao servidor ao ligar a rede (Chrome, `sync`) | cenário (b) |
| Firefox pelo plano B; `SIMULAR_503=3` → cerca de 1 s, 2 s, 4 s | cenário (g): 1,16 s, 2,42 s e 4,42 s (a repetir num Firefox real) |
| «É esta» sobe `comunicacoes`; «É outra» cria uma nova | cenários (c) e (e) |
| Sem rede → «Juntada à n.º …»; IndexedDB coerente | cenário (d) e `d3-indexeddb.png` |
| `SIMULAR_PERDA_RESPOSTA=1`: duas tentativas, a segunda `Idempotent-Replayed`, o contador sobe uma vez | cenário (f) |
| Falha de rede ou 5xx nunca apaga; 400/409/410 marca erro e continua | cenários (d), (g), (i) e extra |
| 410 mostrado com uma ação possível | cenário (i): «Comunicar como nova» |
| `PATCH` para `resolvida` aparece sem recarregar | cenário (h) |
| `bd.js` na página e no SW; sem bibliotecas além do Leaflet | `importScripts('/bd.js', '/sincronizacao.js')`; `public/` só tem `vendor/leaflet` |
| Cenários (a)–(i) com capturas e tabela de gatilhos | secções acima |
