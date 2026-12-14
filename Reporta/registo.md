# Reporta · Registo

| Sprint | Conteúdo | Estado |
| ------ | -------- | ------ |
| 1 | contrato `reporta.openapi.yaml`, esqueleto do servidor (rotas a `501`) e da PWA | concluído |
| 2 | servidor: as 8 rotas de `/v1`, deteção de duplicados, idempotência, persistência em JSON | concluído (secção «Sprint 2») |
| 3 | servidor em MongoDB (Mongoose); cliente offline-first: IndexedDB, cache, fila de saída, sincronização, formulário | concluído (secção «Sprint 3») |
| 4 | consolidação, reflexão 4.8 e entrega; a etapa 4.6 (OAuth), opcional, **não foi feita** | concluído (secção «Sprint 4», no fim) |

---

## Arranque do zero

**Requisitos:** Node.js 20.6 ou mais recente (por causa de `--env-file`) e uma base **MongoDB**, local ou alojada.

**1. Obter uma base MongoDB** (uma das duas):

| Opção | Passos | `MONGODB_URI` |
| ----- | ------ | ------------- |
| **Local** | instalar o *MongoDB Community Server* (fica a correr como serviço do Windows, «MongoDB Server»); o *MongoDB Compass*, instalado com ele, serve para ver as coleções | `mongodb://127.0.0.1:27017/reporta` |
| **Alojada (MongoDB Atlas)** | criar um cluster gratuito (M0); em *Database Access*, criar um utilizador com palavra-passe; em *Network Access*, acrescentar o IP do computador; em *Connect → Drivers*, copiar o endereço | `mongodb+srv://<utilizador>:<palavra-passe>@<cluster>.mongodb.net/reporta` |

Na base local, usa-se `127.0.0.1` e não `localhost`: nas versões recentes do Node, `localhost` pode resolver para `::1`, onde o MongoDB não está a ouvir. O nome no fim do endereço (`/reporta`) é o da base; o servidor cria as coleções e os índices no primeiro arranque.

**2. Configurar e arrancar** (na pasta `servidor`):

```
npm install
copy .env.exemplo .env          (Windows; em Linux/macOS: cp .env.exemplo .env)
```

No `.env`, preencher `MONGODB_URI` e `ADMIN_TOKEN` (qualquer texto; é o que se envia em `X-Admin-Token`). As variáveis de ensaio ficam vazias. Depois:

```
node --env-file=.env servidor.js
```

Tem de aparecer:

```
Reporta em http://localhost:3000  (API em /v1)
MongoDB: reporta (0 ocorrências)
```

A aplicação fica em `http://localhost:3000/` e a API em `http://localhost:3000/v1`. Sem `MONGODB_URI`, ou se não conseguir ligar-se, o servidor termina com uma mensagem a dizer porquê. `npm test` corre os 17 testes do servidor contra um MongoDB em `mongodb://127.0.0.1:27017` (ou `MONGODB_URI_TESTES`).

| Variável | Para que serve | Por omissão |
| -------- | -------------- | ----------- |
| `PORTO` | porto do servidor | `3000` |
| `MONGODB_URI` | ligação ao MongoDB (ver acima) | obrigatória |
| `ADMIN_TOKEN` | valor esperado em `X-Admin-Token` (sem valor, o `PATCH` dá sempre `403`) | vazio |
| `SIMULAR_PERDA_RESPOSTA` | `1`: executa e guarda a operação e fecha a ligação sem responder, na 1.ª vez de cada chave | vazio (desligada) |
| `SIMULAR_503` | `n`: os próximos `n` `POST` recebem `503` com `Retry-After: 2`, sem efeitos | vazio (desligada) |

Não há variáveis de OAuth nem de sessão, porque a etapa 4.6 não foi feita.

---

# Sprint 1 · Contrato e esqueleto

## Diagnóstico inicial

**(a) A Ana e o Bruno comunicam o mesmo buraco sem rede, com dez minutos de diferença, e a Ana sincroniza primeiro.**
Quando a pendente da Ana chega, não há semelhante: o servidor cria a ocorrência com `comunicacoes = 1` e responde `201` (`criada`). Quando chega a do Bruno, que nunca viu candidatas porque estava sem rede, o servidor procura semelhantes e encontra a da Ana: mesma categoria, não resolvida e dentro dos 15 m. Funde a comunicação nela, o contador passa a 2 e responde `200` (`reforcada`). No telemóvel do Bruno, a comunicação aparece como «Juntada à n.º …».
Se for a Ana a comunicá-lo duas vezes, são duas pendentes com chaves diferentes. A primeira cria a ocorrência. A segunda encontra-a como semelhante, mas a Ana já a comunicou, por isso o servidor responde `200` (`ja-comunicada`) e o contador **não sobe**: cada cidadão conta uma vez. Se for a mesma pendente reenviada, com a mesma chave, o servidor reconhece a `Idempotency-Key` e devolve a resposta guardada.

**(b) Precisão do GPS de 60 m com um raio de 15 m.**
O ponto pode estar até cerca de 60 m do sítio real, quatro vezes o raio, por isso a deteção pode falhar nos dois sentidos:
- **Duplicado não detetado (falso negativo):** o mesmo buraco, comunicado com um ponto deslocado 40 m, fica fora do raio e nasce uma segunda ocorrência.
- **Fusão errada (falso positivo):** o ponto impreciso cai a menos de 15 m de outro buraco, diferente, e a comunicação é juntada a um problema que não é o seu.

A interface deve mostrar a precisão ao cidadão («±60 m»). Quando for pior do que o raio da categoria, deve avisá-lo e esperar uns segundos por uma leitura melhor (`watchPosition` com `enableHighAccuracy`). Com rede, deve pedir-lhe que ajuste o ponto no mapa e mostrar as candidatas para ele decidir («É esta» / «É outra»). Sem rede, grava a precisão com a comunicação (`localizacao.precisao`) e o servidor decide quando ela chegar.

**(c) A comunicação do Rui, feita sem rede, é fundida na ocorrência 87.**
O registo local do Rui é uma pendente com `idLocal`, sem id do servidor. Quando chega a resposta `200` (`reforcada`, ocorrência 87), o dispositivo **não cria uma ocorrência sua**: liga esse registo à que já existia. Numa só transação, faz três escritas:
- apaga a pendente;
- grava em `minhas` `{ idLocal, ocorrenciaId: 87, resultado: 'reforcada', enviadaEm }`;
- faz `put` da ocorrência 87, com o contador atualizado, em `ocorrencias`.

A lista mostra «Juntada à n.º 87 (6 comunicações)». As mudanças seguintes da 87, como passar a `resolvida`, chegam ao Rui pelo pull.

**(d) Porque não basta o cliente perguntar `GET /v1/ocorrencias/semelhantes` antes de criar.**
A pergunta mostra o estado do servidor **naquele momento** e **só quando há rede**; a decisão final tem de ser do servidor quando a pendente chega. Exemplos em que a pergunta não evita o duplicado:
1. **Sem rede:** o cidadão comunica em modo avião e nunca vê candidatas; a pendente é enviada mais tarde.
2. **Corrida:** a Ana e o Bruno perguntam ao mesmo tempo. Nenhum vê candidatas, ambos escolhem criar e, sem a verificação no servidor, nasceriam duas ocorrências.
3. **Pendente atrasada:** a pergunta é feita às 10h, mas a pendente só sai às 18h. Entretanto, outra pessoa comunicou o mesmo problema.
4. **Pergunta falhada:** o pedido demora mais de 3 s ou dá erro, e a página grava diretamente uma pendente de ocorrência.

---

## 4.1 · Contrato e estratégia

**Contrato.** `reporta.openapi.yaml`, OpenAPI 3.0.3, versão `1.0.0`:

- **esquemas pedidos:** `Categoria` (`codigo`, `nome`, `descricao`, `raio`), `Localizacao` (`lat`, `lng`, `precisao` em metros), `Ocorrencia` (`id`, `categoria`, `descricao`, `localizacao`, `temFotografia`, `estado`, `comunicacoes`, `criadaEm`, `atualizadaEm`, `versao`) e `Erro` (`codigo`, `mensagem`, `detalhes`);
- **esquemas auxiliares:** `CodigoCategoria`, `NovaOcorrencia`, `NovoReforco`, `ResultadoComunicacao`, `Candidatas`, `Alteracoes` e `AlteracaoEstado`;
- **cabeçalhos:**
  - `X-Cidadao` e `X-Admin-Token` são esquemas de segurança `apiKey` em cabeçalho;
  - `Idempotency-Key` é um parâmetro opcional dos dois `POST`, um UUID;
  - `Location`, `Idempotent-Replayed` e `Cache-Control` vêm nas respostas;
- **erros:** todas as operações têm uma resposta `default` (`Erro`), que cobre o `501` deste sprint e o `503` dos ensaios.

| Operação | `operationId` | Segurança | Respostas |
| -------- | ------------- | --------- | --------- |
| `GET /v1/categorias` | `listarCategorias` | pública | `200` |
| `GET /v1/ocorrencias/semelhantes` | `procurarSemelhantes` | pública | `200`, `400` |
| `GET /v1/ocorrencias?bbox=` | `listarOcorrencias` | pública | `200`, `400` |
| `POST /v1/ocorrencias` | `comunicarOcorrencia` | `X-Cidadao` | `201` criada; `200` reforçada ou já comunicada; `400`, `401`, `409` |
| `POST /v1/ocorrencias/{id}/reforcos` | `reforcarOcorrencia` | `X-Cidadao` | `201` reforçada; `200` já comunicada; `400`, `401`, `404`, `409`, `410` |
| `GET /v1/ocorrencias/{id}/fotografia` | `obterFotografia` | pública | `200` `image/jpeg`, `404` |
| `GET /v1/ocorrencias/alteracoes` | `listarAlteracoes` | `X-Cidadao` | `200`, `400`, `401` |
| `PATCH /v1/admin/ocorrencias/{id}` | `alterarEstado` | `X-Admin-Token` | `200`, `400`, `403`, `404` |

Acrescentámos `400` ao reforço, porque uma `Idempotency-Key` que não seja UUID ou um corpo inválido dão `400` (4.2), e ao `PATCH`, para um `estado` fora da lista.

**Validação.**
- `@apidevtools/swagger-parser`: válido.
- `npx @redocly/cli lint reporta.openapi.yaml`: **sem erros**, com 2 avisos de estilo, que não são erros:
  - `no-server-example.com`: o servidor é `localhost`;
  - `operation-4xx-response`: `GET /categorias` não tem resposta 4xx, porque não tem parâmetros que possam ser inválidos.
- O ficheiro deve também ser colado em [editor.swagger.io](https://editor.swagger.io) e confirmado sem erros.

### Pedidos (tabela de 4.1)

| Pedido | `Cache-Control` | Quem o faz (página / SW) | Funciona sem rede? | Pode ser repetido sem efeitos adicionais? |
| ------ | --------------- | ------------------------ | ------------------ | ----------------------------------------- |
| `GET /v1/categorias` | `public, max-age=86400` | página, ao arrancar; guarda as categorias em `meta` | o pedido não; o formulário usa a cópia em `meta` | sim: só lê |
| `GET /v1/ocorrencias/semelhantes` | `no-store` | página, antes de gravar | não: sem rede (ou sem resposta em 3 s) grava logo uma pendente de ocorrência | sim: só lê |
| `GET /v1/ocorrencias?bbox=` | `no-cache` | página, para o mapa | não: sem rede não há mapa; a lista vem de IndexedDB | sim: só lê |
| `POST /v1/ocorrencias` sem `Idempotency-Key` | `no-store` | nenhum dos nossos clientes (só `curl`) | não | **não**: o resultado da repetição depende do estado do servidor nesse momento (pode dar `ja-comunicada` por acaso ou criar uma segunda ocorrência) |
| `POST /v1/ocorrencias` com `Idempotency-Key` | `no-store` | service worker, em `executarSincronizacao()` | não: fica em `pendentes` e sai quando houver rede | **sim**, com a mesma chave e o mesmo corpo durante 24 h: devolve a resposta guardada com `Idempotent-Replayed: true` |
| `POST /v1/ocorrencias/{id}/reforcos` com `Idempotency-Key` | `no-store` | service worker, em `executarSincronizacao()` | não: fica em `pendentes` (tipo `reforco`) | **sim**, nas mesmas condições; o contador só sobe uma vez |
| `GET /v1/ocorrencias/alteracoes` | `private, no-store` | service worker, depois do push | não: a lista local continua visível | sim: só lê |

**Antes de avançar.**

- **O que identifica o cidadão em cada pedido protegido?**
  - **Sem OAuth:** o cabeçalho `X-Cidadao`, com um UUID gerado na primeira utilização (`crypto.randomUUID()`) e guardado em IndexedDB (loja `meta`). A página e o service worker leem-no de lá e juntam-no a cada pedido protegido. Cada pendente guarda o `cidadao` com que foi criada.
  - **Com OAuth:** o cookie de sessão `HttpOnly` criado pelo servidor depois de trocar o código pelo token do fornecedor. Nem a página nem o service worker o leem: o browser junta-o aos pedidos para `/v1`.
- **Pode uma resposta de `GET /v1/ocorrencias/semelhantes` vir da Cache API?** Não.
  - A resposta descreve o estado do servidor **naquele momento**. Uma cópia guardada podia mostrar como candidata uma ocorrência já resolvida, com o contador antigo, ou esconder uma criada há minutos por outro cidadão. O cidadão decidiria «É esta» ou «É outra» com informação errada.
  - Cada ponto (`lat`, `lng`) dá um URL diferente, por isso uma cópia quase nunca seria reaproveitada.
  - Sem rede, uma cópia antiga daria uma falsa garantia. O comportamento certo é gravar a pendente e deixar a decisão ao servidor.

  Por isso a resposta é `no-store`, e no service worker nenhum pedido a `/v1/` passa pela Cache API.

---

## Verificação do sprint

| Critério | Como se verificou | Resultado |
| -------- | ----------------- | --------- |
| Contrato válido, 8 operações, 4 esquemas | swagger-parser e Redocly lint | sem erros (2 avisos de estilo, explicados acima) |
| Arranque só com `express` | `npm install` numa cópia sem `node_modules`, `.env` a partir de `.env.exemplo`, `node --env-file=.env servidor.js` | arranca; `package.json` só tem `express` |
| 8 rotas → `501` com corpo `Erro` | `curl -i` a cada operação | todas `501`, por exemplo `{"codigo":501,"mensagem":"Operação ainda não implementada: POST /v1/ocorrencias/{id}/reforcos."}` |
| Rota inexistente → `404` | `GET /v1/inexistente`, `DELETE /v1/categorias`, `GET /nao-existe.html` | `404` com corpo `Erro` |
| JSON mal formado | `POST /v1/ocorrencias` com `{mal` | `400` com corpo `Erro` |
| Página e service worker | Chromium (Playwright): `http://localhost:3000/` | `/sw.js` registado com âmbito `/`, `activated`, a controlar a página; rodapé «Service worker: ativo» |
| Manifesto | Chromium, `Page.getAppManifest` e `Page.getInstallabilityErrors` | 0 erros no manifesto, 0 erros de instalabilidade; ícones 192 e 512 px, `display: standalone`, `start_url: /` |
| `.env` e `node_modules/` fora do repositório | `.gitignore` | excluídos; `.env.exemplo` incluído |

No Chrome, confirma-se em DevTools → Application → **Service workers** (`sw.js`, *activated and is running*) e → **Manifest** (nome, ícones e sem erros).

---

# Sprint 2 · Servidor

> No sprint 3, a cópia em ficheiro JSON foi substituída por MongoDB. Esta secção descreve o servidor tal como ficou no fim do sprint 2 (`Reporta-sprint2.zip`).

## Antes de avançar (4.2)

**A Ana e o Bruno enviam ao mesmo tempo o mesmo buraco.**

```
  Node.js: uma só thread
  ─────────────────────────────────────────────────────────────────
  pedido da Ana   procurarSemelhantes → nenhuma
                  cria a ocorrência (comunicacoes = 1), guarda
                  responde 201 criada
                                     │  (sem await: o pedido do Bruno espera)
  pedido do Bruno procurarSemelhantes → encontra a da Ana (8 m)
                  comunicacoes = 2, guarda
                  responde 200 reforcada
```

O Node.js executa o JavaScript numa só thread. Um pedido só dá lugar a outro quando encontra um `await` ou termina. Entre a procura e a escrita não há nenhum `await`, e a gravação usa `writeFileSync`. Por isso o pedido do Bruno só corre depois de a ocorrência da Ana existir. No ensaio, com os dois `curl` lançados em paralelo, um recebeu `201 criada` e o outro `200 reforcada` (`comunicacoes = 2`). Nasceu só uma ocorrência.

**Se `procurarSemelhantes` lesse de uma base de dados com `await`:** o pedido da Ana pararia no `await`, o do Bruno faria a sua procura, e nenhum veria o outro. Nasceriam duas ocorrências. Seria preciso tratar um pedido de cada vez (uma fila ou um *lock*) ou fazer a procura e a escrita na mesma transação da base de dados.

## Critérios de aceitação

**Como foram verificados:** com `curl` no **cmd** do Windows, contra o servidor do sprint 2 acabado de arrancar (sem a pasta `dados/`). No `.env`: `ADMIN_TOKEN=viseu-admin-2026` e as duas variáveis `SIMULAR_…` vazias, exceto nos critérios 8 e 9.

```
cd servidor
node --env-file=.env servidor.js
```

Noutro cmd, uma vez:

```
set B=http://localhost:3000/v1
set ANA=a0a0a0a0-0000-4000-8000-000000000001
set BRUNO=b0b0b0b0-0000-4000-8000-000000000002
set CARLA=c0c0c0c0-0000-4000-8000-000000000003
set DANI=d0d0d0d0-0000-4000-8000-000000000004
set ADMIN=viseu-admin-2026
set J=Content-Type: application/json
```

**Ordem dos pedidos:** 2, 3, 4, 1, 5 a 11. O critério 1 usa a ocorrência criada no 3, e os números de `versao` seguem esta ordem.

**Leitura das respostas:** cada `curl -i` mostra o código, os cabeçalhos que importam e o corpo. Os UUID aparecem cortados («da02a013-…») e os campos que não interessam ao critério aparecem como `…`. Os pontos de teste ficam na Rua Formosa, em Viseu: o ponto base é `40.65780, -7.91310`, o ponto 8 m ao lado é `40.65787` e o de 25 m é `40.65802`.

### 1. Nenhuma rota responde `501`; todas as respostas seguem o contrato

Depois do critério 3, guarda-se o id da Ana: `set ID=da02a013-…` (o do `Location`).

| # | Rota | Comando | Resposta |
| - | ---- | ------- | -------- |
| 1 | `GET /categorias` | `curl -i %B%/categorias` | `200 OK` (critério 2) |
| 2 | `GET /ocorrencias/semelhantes` | `curl -i "%B%/ocorrencias/semelhantes?categoria=buraco&lat=40.65787&lng=-7.91310"` | `200 OK` · `{"candidatas":[{"ocorrencia":{"id":"da02a013-…",…,"comunicacoes":2},"distancia":8}]}` |
| 3 | `GET /ocorrencias?bbox=` | `curl -i "%B%/ocorrencias?bbox=-7.92,40.65,-7.90,40.66"` | `200 OK` · `[{"id":"da02a013-…","categoria":"buraco",…}]` |
| 4 | `POST /ocorrencias` | `curl -i -X POST %B%/ocorrencias -H "X-Cidadao: %CARLA%" -H "%J%" -d "{}"` | `400 Bad Request` · `{"codigo":400,"mensagem":"O pedido tem campos inválidos.","detalhes":[{"campo":"categoria",…},{"campo":"descricao",…},{"campo":"localizacao",…}]}` |
| 5 | `POST /ocorrencias/{id}/reforcos` | `curl -i -X POST %B%/ocorrencias/%ID%/reforcos -H "X-Cidadao: %CARLA%" -H "%J%" -d "{}"` | `201 Created` · `{"resultado":"reforcada","ocorrencia":{…,"comunicacoes":3,"versao":3}}` |
| 6 | `GET /ocorrencias/{id}/fotografia` | `curl -i %B%/ocorrencias/%ID%/fotografia` | `404 Not Found` · `{"codigo":404,"mensagem":"A ocorrência não existe ou não tem fotografia."}` |
| 7 | `GET /ocorrencias/alteracoes` | `curl -i "%B%/ocorrencias/alteracoes?desde=0" -H "X-Cidadao: %ANA%"` | `200 OK` · `{"alteracoes":[{"id":"da02a013-…",…,"versao":3}],"cursor":3}` |
| 8 | `PATCH /admin/ocorrencias/{id}` | `curl -i -X PATCH %B%/admin/ocorrencias/%ID% -H "%J%" -d "{\"estado\":\"aberta\"}"` | `403 Forbidden` · `{"codigo":403,"mensagem":"É necessário um X-Admin-Token válido."}` |
| — | rota que não existe | `curl -i %B%/rota-que-nao-existe` | `404 Not Found` · `{"codigo":404,"mensagem":"Recurso inexistente: GET /v1/rota-que-nao-existe."}` |

Nenhuma resposta é `501`. Todos os erros seguem o esquema `Erro` (`codigo`, `mensagem` e, nos `400`, `detalhes`). Os códigos, os cabeçalhos (`Location`, `Cache-Control`) e os corpos são os do `reporta.openapi.yaml`.

### 2. Categorias com os raios

```
curl -i %B%/categorias
```

```
HTTP/1.1 200 OK
Cache-Control: public, max-age=86400

[{"codigo":"buraco","nome":"Buraco",…,"raio":15},{"codigo":"semaforo","nome":"Semáforo",…,"raio":40},
 {"codigo":"iluminacao","nome":"Iluminação",…,"raio":20},{"codigo":"sinalizacao","nome":"Sinalização",…,"raio":20},
 {"codigo":"outro","nome":"Outro",…,"raio":10}]
```

São os raios do enunciado, sem alterações.

### 3. Dois cidadãos, `buraco` a menos de 15 m → `201` e `200 reforcada`

A Ana:

```
curl -i -X POST %B%/ocorrencias -H "X-Cidadao: %ANA%" -H "%J%" -d "{\"categoria\":\"buraco\",\"descricao\":\"Buraco fundo na Rua Formosa\",\"localizacao\":{\"lat\":40.65780,\"lng\":-7.91310,\"precisao\":6}}"
```

```
HTTP/1.1 201 Created
Location: /v1/ocorrencias/da02a013-…
Cache-Control: no-store

{"resultado":"criada","ocorrencia":{"id":"da02a013-…","categoria":"buraco",…,"estado":"aberta","comunicacoes":1,…,"versao":1}}
```

O Bruno, 8 m ao lado:

```
curl -i -X POST %B%/ocorrencias -H "X-Cidadao: %BRUNO%" -H "%J%" -d "{\"categoria\":\"buraco\",\"descricao\":\"Cova grande na faixa da direita\",\"localizacao\":{\"lat\":40.65787,\"lng\":-7.91310,\"precisao\":9}}"
```

```
HTTP/1.1 200 OK
Location: /v1/ocorrencias/da02a013-…                                   ← a mesma da Ana

{"resultado":"reforcada","ocorrencia":{"id":"da02a013-…",…,"comunicacoes":2,…,"versao":2}}
```

### 4. O mesmo cidadão repete → `200 ja-comunicada`, o contador não sobe

O mesmo comando do Bruno, outra vez:

```
HTTP/1.1 200 OK
Location: /v1/ocorrencias/da02a013-…

{"resultado":"ja-comunicada","ocorrencia":{"id":"da02a013-…",…,"comunicacoes":2,…,"versao":2}}   ← continua 2
```

### 5. Categoria diferente, distância acima do raio ou ocorrência resolvida → `201`

**a) `semaforo` no mesmo sítio do buraco:**

```
curl -i -X POST %B%/ocorrencias -H "X-Cidadao: %CARLA%" -H "%J%" -d "{\"categoria\":\"semaforo\",\"descricao\":\"Semaforo intermitente no cruzamento\",\"localizacao\":{\"lat\":40.65787,\"lng\":-7.91310,\"precisao\":9}}"
```

```
HTTP/1.1 201 Created
Location: /v1/ocorrencias/8ae49d4c-…

{"resultado":"criada","ocorrencia":{"id":"8ae49d4c-…","categoria":"semaforo",…,"comunicacoes":1,…,"versao":4}}
```

**b) `buraco` a 25 m (raio de 15 m):**

```
curl -i -X POST %B%/ocorrencias -H "X-Cidadao: %CARLA%" -H "%J%" -d "{\"categoria\":\"buraco\",\"descricao\":\"Buraco mais acima na mesma rua\",\"localizacao\":{\"lat\":40.65802,\"lng\":-7.91310,\"precisao\":5}}"
```

```
HTTP/1.1 201 Created
Location: /v1/ocorrencias/45fa3c37-…

{"resultado":"criada","ocorrencia":{"id":"45fa3c37-…","categoria":"buraco",…,"comunicacoes":1,…,"versao":5}}
```

**c) Ocorrência resolvida:** depois do critério 10, que resolve a `da02a013-…`, o pedido da Ana do critério 3 repetido tal e qual:

```
HTTP/1.1 201 Created
Location: /v1/ocorrencias/6c72c3a7-…                                   ← id novo

{"resultado":"criada","ocorrencia":{"id":"6c72c3a7-…","categoria":"buraco",…,"comunicacoes":1,…,"versao":10}}
```

### 6. Descrição com menos de 10 caracteres ou fotografia acima de 300 KB → `400`

Descrição com 6 caracteres:

```
curl -i -X POST %B%/ocorrencias -H "X-Cidadao: %ANA%" -H "%J%" -d "{\"categoria\":\"buraco\",\"descricao\":\"Buraco\",\"localizacao\":{\"lat\":40.6578,\"lng\":-7.9131,\"precisao\":6}}"
```

```
HTTP/1.1 400 Bad Request

{"codigo":400,"mensagem":"O pedido tem campos inválidos.","detalhes":[{"campo":"descricao","problema":"tem de ter entre 10 e 500 caracteres"}]}
```

Fotografia de 310 KB (o pedido é gravado primeiro num ficheiro, por ser grande demais para a linha de comandos):

```
node -e "const b=Buffer.alloc(310*1024);b[0]=255;b[1]=216;b[2]=255;require('fs').writeFileSync('grande.json',JSON.stringify({categoria:'buraco',descricao:'Buraco com fotografia grande',localizacao:{lat:40.6578,lng:-7.9131,precisao:6},fotografia:'data:image/jpeg;base64,'+b.toString('base64')}))"
curl -i -X POST %B%/ocorrencias -H "X-Cidadao: %ANA%" -H "%J%" --data-binary @grande.json
```

```
HTTP/1.1 400 Bad Request

{"codigo":400,"mensagem":"O pedido tem campos inválidos.","detalhes":[{"campo":"fotografia","problema":"tem de ter, no máximo, 300 KB"}]}
```

### 7. Mesma `Idempotency-Key` e mesmo corpo → `Idempotent-Replayed: true`; corpo diferente → `409`

```
curl -i -X POST %B%/ocorrencias -H "X-Cidadao: %DANI%" -H "Idempotency-Key: 6f1c2a4e-8b3d-4c1f-9a7e-2d5b8c0f1e34" -H "%J%" -d "{\"categoria\":\"outro\",\"descricao\":\"Banco de jardim partido no Rossio\",\"localizacao\":{\"lat\":40.6600,\"lng\":-7.9200,\"precisao\":5}}"
```

1.ª vez:

```
HTTP/1.1 201 Created
Location: /v1/ocorrencias/cb9eb438-…

{"resultado":"criada","ocorrencia":{"id":"cb9eb438-…","categoria":"outro",…,"comunicacoes":1,…,"versao":6}}
```

O mesmo comando, outra vez:

```
HTTP/1.1 201 Created
Location: /v1/ocorrencias/cb9eb438-…
Idempotent-Replayed: true

{"resultado":"criada","ocorrencia":{"id":"cb9eb438-…",…,"comunicacoes":1,…,"versao":6}}   ← a resposta guardada; nada mudou
```

A mesma chave com `"descricao":"Banco de jardim todo partido"`:

```
HTTP/1.1 409 Conflict

{"codigo":409,"mensagem":"A Idempotency-Key já foi usada com um corpo diferente."}
```

### 8. `SIMULAR_PERDA_RESPOSTA=1` → sem resposta; a repetição não cria outra

No `.env`, `SIMULAR_PERDA_RESPOSTA=1`, e o servidor foi reiniciado. Os dados mantêm-se.

```
curl -i -X POST %B%/ocorrencias -H "X-Cidadao: %ANA%" -H "Idempotency-Key: 0b7a9c3e-1d2f-4a5b-8c6d-7e8f9a0b1c2d" -H "%J%" -d "{\"categoria\":\"iluminacao\",\"descricao\":\"Candeeiro apagado em frente ao 40\",\"localizacao\":{\"lat\":40.6650,\"lng\":-7.9150,\"precisao\":8}}"
```

```
curl: (52) Empty reply from server
```

No terminal do servidor:

```
[ensaio] resposta perdida em POST /v1/ocorrencias
```

O mesmo comando, outra vez:

```
HTTP/1.1 201 Created
Location: /v1/ocorrencias/a9278b79-…
Idempotent-Replayed: true

{"resultado":"criada","ocorrencia":{"id":"a9278b79-…","categoria":"iluminacao",…,"comunicacoes":1,…,"versao":7}}
```

Confirmação de que há um só candeeiro:

```
curl -i "%B%/ocorrencias?bbox=-7.92,40.66,-7.91,40.67"
```

```
HTTP/1.1 200 OK

[{"id":"cb9eb438-…","categoria":"outro",…},{"id":"a9278b79-…","categoria":"iluminacao",…}]   ← um só iluminacao
```

No fim, `SIMULAR_PERDA_RESPOSTA=` (vazio) e o servidor reiniciado.

### 9. `SIMULAR_503` → `503` com `Retry-After: 2`

No `.env`, `SIMULAR_503=1`, e o servidor foi reiniciado.

```
curl -i -X POST %B%/ocorrencias -H "X-Cidadao: %DANI%" -H "%J%" -d "{\"categoria\":\"outro\",\"descricao\":\"Papeleira arrancada na paragem\",\"localizacao\":{\"lat\":40.6610,\"lng\":-7.9210,\"precisao\":5}}"
```

```
HTTP/1.1 503 Service Unavailable
Retry-After: 2

{"codigo":503,"mensagem":"Serviço temporariamente indisponível. Tente de novo dentro de 2 s."}
```

O mesmo comando, outra vez:

```
HTTP/1.1 201 Created                                                   ← o 503 não tinha criado nada
Location: /v1/ocorrencias/0a93167b-…

{"resultado":"criada","ocorrencia":{"id":"0a93167b-…","categoria":"outro",…,"comunicacoes":1,…,"versao":8}}
```

No fim, `SIMULAR_503=` (vazio) e o servidor reiniciado.

### 10. `PATCH` para `resolvida`: aparece em `alteracoes` de quem comunicou, não de outro cidadão; reforço → `410`

O cursor do Bruno antes da mudança:

```
curl -i "%B%/ocorrencias/alteracoes?desde=0" -H "X-Cidadao: %BRUNO%"
```

```
HTTP/1.1 200 OK
Cache-Control: private, no-store

{"alteracoes":[{"id":"da02a013-…","categoria":"buraco",…,"estado":"aberta","comunicacoes":3,…,"versao":3}],"cursor":3}
```

Sem o token de administração:

```
curl -i -X PATCH %B%/admin/ocorrencias/%ID% -H "%J%" -d "{\"estado\":\"resolvida\"}"
```

```
HTTP/1.1 403 Forbidden

{"codigo":403,"mensagem":"É necessário um X-Admin-Token válido."}
```

Com o token:

```
curl -i -X PATCH %B%/admin/ocorrencias/%ID% -H "X-Admin-Token: %ADMIN%" -H "%J%" -d "{\"estado\":\"resolvida\"}"
```

```
HTTP/1.1 200 OK

{"id":"da02a013-…","categoria":"buraco",…,"estado":"resolvida","comunicacoes":3,…,"versao":9}
```

O Bruno, que a comunicou, desde o cursor anterior:

```
curl -i "%B%/ocorrencias/alteracoes?desde=3" -H "X-Cidadao: %BRUNO%"
```

```
HTTP/1.1 200 OK

{"alteracoes":[{"id":"da02a013-…",…,"estado":"resolvida",…,"versao":9}],"cursor":9}
```

A Dani, que nunca a comunicou:

```
curl -i "%B%/ocorrencias/alteracoes?desde=3" -H "X-Cidadao: %DANI%"
```

```
HTTP/1.1 200 OK

{"alteracoes":[{"id":"cb9eb438-…","categoria":"outro",…,"versao":6},{"id":"0a93167b-…","categoria":"outro",…,"versao":8}],"cursor":8}
```

Só aparecem as duas ocorrências da própria Dani; a `da02a013-…` não aparece.

Reforço da ocorrência resolvida:

```
curl -i -X POST %B%/ocorrencias/%ID%/reforcos -H "X-Cidadao: %DANI%" -H "%J%" -d "{}"
```

```
HTTP/1.1 410 Gone

{"codigo":410,"mensagem":"A ocorrência já foi resolvida. Comunique o problema como nova ocorrência."}
```

### 11. Os dados sobrevivem a um reinício; sem base de dados; só `express`

O servidor foi parado (`Ctrl + C`) e arrancado de novo:

```
Reporta em http://localhost:3000  (API em /v1)
Dados: …\servidor\dados\ocorrencias.json (7 ocorrências)
```

```
curl -i "%B%/ocorrencias?bbox=-7.93,40.65,-7.90,40.67"
```

```
HTTP/1.1 200 OK
Cache-Control: no-cache

[{"id":"8ae49d4c-…","categoria":"semaforo",…},{"id":"45fa3c37-…","categoria":"buraco",…},
 {"id":"cb9eb438-…","categoria":"outro",…},{"id":"a9278b79-…","categoria":"iluminacao",…},
 {"id":"0a93167b-…","categoria":"outro",…},{"id":"6c72c3a7-…","categoria":"buraco",…}]   ← a resolvida não aparece no mapa
```

```
curl -i "%B%/ocorrencias/alteracoes?desde=0" -H "X-Cidadao: %BRUNO%"
```

```
HTTP/1.1 200 OK

{"alteracoes":[{"id":"da02a013-…",…,"estado":"resolvida","comunicacoes":3,…,"versao":9}],"cursor":9}   ← continua a saber quem a comunicou
```

As 7 ocorrências estão em `servidor/dados/ocorrencias.json`, que é lido no arranque. Não há base de dados, e o `package.json` tem só `express` em `dependencies`.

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

---

# Sprint 4 · Consolidação, reflexão e entrega

A etapa 4.6 (OAuth com PKCE), opcional, **não foi feita**. O cidadão continua a identificar-se só pelo UUID do dispositivo em `X-Cidadao`, e as dependências continuam a ser `express` e `mongoose`.

## O que mudou na versão final

| Onde | Mudança | Porquê |
| ---- | ------- | ------ |
| `servidor.js` | um endereço com `%` mal formado (por exemplo `/v1/ocorrencias/%ID%/reforcos`, com a variável por preencher) responde `404` com o esquema `Erro`, em vez de `500` | o router do Express não consegue descodificar o `{id}` e lança um `URIError`; um recurso com esse endereço não existe, e `404` está previsto no contrato para todas as operações com `{id}` |
| `app.js`, `index.html` | `navigator.storage.persist()` no arranque; o resultado aparece no rodapé («Armazenamento: …») e na consola | pedido da consolidação (ver abaixo) |
| `estilos.css` | laranja dos botões de `#ea580c` para `#c2410c`; texto laranja próprio para o tema escuro (`#fdba74`) | contraste insuficiente apontado pelo Lighthouse (texto branco sobre `#ea580c`: 3,6:1; sobre `#c2410c`: 5,2:1) |
| `index.html` | `<label for="fotografia">` no campo da fotografia | o campo só tinha a `<legend>` do grupo; o Lighthouse aponta-o como campo sem rótulo |
| `formulario.js` | `aria-label` nos botões «É esta» e «É outra» de cada candidata, com o número da ocorrência | com várias candidatas, um leitor de ecrã anunciava vários botões iguais |
| `sw.js` | cache `interface-v1` → **`interface-v2`** | os ficheiros da interface mudaram; o `activate` apaga a cache antiga e os dispositivos recebem a versão nova |

## Contrato revisto

- `reporta.openapi.yaml`, versão `1.0.0`: `@apidevtools/swagger-parser` → **válido**. Deve ser colado também em [editor.swagger.io](https://editor.swagger.io) e confirmado sem erros.
- Revisto contra o servidor final: as 8 operações, os códigos, os cabeçalhos (`Location`, `Idempotent-Replayed`, `Retry-After`, `Cache-Control`) e os esquemas correspondem ao que o servidor faz. Não houve mudanças a fazer no contrato.
- **Conformidade:** 29 pedidos reais ao servidor final, um por operação e por código de resposta, validados contra o contrato (estado, corpo e cabeçalhos): **29 conformes, 0 com problemas**.
- `npm test`: **17/17**.

## Testes T1 a T7 (4.7), versão final

Corridos contra o servidor final, com a base vazia. As respostas são **iguais** às do sprint 3 (e às do sprint 2): comparadas linha a linha, só mudam os UUID.

| # | Pedido | Resultado |
| - | ------ | --------- |
| T1 | Ana, buraco em (40.2810, -7.5040) | `201`, `criada`, `comunicacoes: 1`, `versao: 1` |
| T2 | Bruno, 8 m ao lado, com `Idempotency-Key` | `200`, `reforcada`, o mesmo `id`/`Location`, `comunicacoes: 2`, `versao: 2` |
| T3 | Bruno outra vez, outra chave | `200`, `ja-comunicada`, `comunicacoes: 2`, `versao: 2` |
| T4 | Carla, 8 m ao lado, `semaforo` | `201`, `criada` (outra ocorrência), `versao: 3` |
| T5 | T2 repetido com a mesma chave; depois a mesma chave com outra descrição | `200` com `Idempotent-Replayed: true`, `reforcada`, `comunicacoes: 2`; depois `409` |
| T6 | `PATCH` da de T1 para `resolvida`; `POST …/reforcos` como Carla | `200`, `estado: resolvida`, `versao: 4`; `410` |
| T7 | `alteracoes?desde=0` como Bruno; depois `?desde=4` | `200` com a ocorrência de T1 (resolvida), `cursor: 4`; `200` `{"alteracoes":[],"cursor":4}` |

Os comandos estão no guia de verificação manual do sprint 3 (formato do cmd do Windows).

## Cenários (a) a (i) (4.7), versão final

Repetidos com a versão a entregar, nas mesmas condições do sprint 3 (Chromium com janela, Background Sync, geolocalização simulada em Viseu, MongoDB local; «Firefox» = Chromium sem `ServiceWorkerRegistration.prototype.sync`). As capturas da pasta `capturas/` foram **substituídas** pelas desta corrida, porque as cores dos botões e o rodapé mudaram.

| Cenário | Resultado na versão final | Capturas |
| ------- | ------------------------- | -------- |
| (a) instalar, modo avião, comunicar com fotografia | 0 erros de instalabilidade; abre sem rede a partir de `interface-v2`; fotografia guardada como `Blob image/jpeg 251 KB`; «⏳ Por enviar»; com rede: `sync` Registered → Dispatched → Completed, `POST /ocorrencias → 201`, «✓ Criada» sem recarregar | `a-abre-offline.png`, `a-por-enviar.png`, `a-criada.png` |
| (b) sem rede, fechar a aplicação, ligar a rede | só `about:blank` aberto; o servidor recebeu `POST /ocorrencias → 201` e o pull `alteracoes?desde=0 → 200`, feitos pelo service worker | — (registo do servidor) |
| (c) «Firefox», com rede, «É esta» | `'sync' in registo` = `false`; candidata «Buraco · a 8 m · 1 comunicação»; `POST …/reforcos → 201`; «🔗 Juntada à n.º … (2 comunicações)» | `c0-formulario.png`, `c1-candidata.png`, `c2-juntada.png` |
| (d) como (c), sem rede | «⏳ Por enviar (1 tentativa)»; com rede, «🔗 Juntada à n.º … (3 comunicações)»; IndexedDB: `pendentes` vazia, `minhas` com `resultado: 'reforcada'`, `ocorrencias` com `comunicacoes: 3` | `d1-por-enviar.png`, `d2-juntada.png`, `d3-indexeddb.png` |
| (e) «É outra» | pendente com `recusadas`; `201`, «✓ Criada»; no servidor, 2 ocorrências (3 e 1 comunicações) | `e-e-outra.png` |
| (f) `SIMULAR_PERDA_RESPOSTA=1`, reforço | 1.ª tentativa «ligação fechada sem resposta»; 2.ª, 5 ms depois, com a mesma chave: `201 (Idempotent-Replayed)`; contador em 2 | `f-perda-resposta.png` |
| (g) «Firefox», `SIMULAR_503=3` | `503`, `503`, `503`, `201` com a mesma chave; intervalos de **1,29 s, 2,21 s e 4,80 s**, dentro de `tempoDeEspera` (1 s, 2 s, 4 s ± 30 %) | `g-503-criada.png` |
| (h) `PATCH` para `resolvida` | «Estado atual: aberta» → «Estado atual: resolvida» ao voltar ao separador, com 0 navegações | `h1-aberta.png`, `h2-resolvida.png` |
| (i) reforço sem rede de uma ocorrência resolvida | `POST …/reforcos → 410`; «⚠ Erro: A ocorrência já foi resolvida…» com **«Comunicar como nova»**, que dá «✓ Criada» | `i1-410.png`, `i2-nova.png` |
| (extra) erro 400 na pendente do meio | `201`, `400`, `201`: a do meio fica com «⚠ Erro…», as outras são enviadas | `x-erro-na-do-meio.png` |

A **tabela de gatilhos** do sprint 3 mantém-se válida sem alterações: o service worker, a fila e o plano B não mudaram.

**A repetir pelo grupo:** os cenários (c), (d) e (g) num Firefox real, e as capturas das DevTools (Application → IndexedDB, Cache Storage com `interface-v2`, Background services → Background sync) no Chrome.

## `navigator.storage.persist()`

A página chama `persist()` no arranque. Sem persistência, o browser pode apagar o IndexedDB quando falta espaço, **incluindo pendentes ainda por enviar**; com persistência, só o utilizador o pode apagar.

| Browser | Resultado | Observação |
| ------- | --------- | ---------- |
| Chromium (ensaio, aplicação **não instalada**, perfil novo) | `persisted()`: `false`; `persist()`: **`false`** | o Chrome não pergunta nada: decide sozinho, com base no envolvimento com o site (aplicação instalada, marcador, notificações) |
| Chrome (aplicação **instalada**) | não persistente (o browser pode apagá-lo) | esperado `true`: uma PWA instalada é um dos critérios do Chrome |
| Firefox |  persistente | o Firefox mostra um pedido de permissão («Permitir que este site guarde dados em armazenamento persistente?»); o resultado depende da resposta |

Para preencher: abrir a aplicação e ver o rodapé «Armazenamento: …», ou a linha `[armazenamento]` na consola.

## Acessibilidade e telemóvel

- **Lighthouse** (modo telemóvel, Chromium), categoria Acessibilidade: **92 → 100**; Boas práticas: 100. O relatório está em `capturas/lighthouse-acessibilidade.html`. O que foi apontado e corrigido: contraste dos botões laranja e campo da fotografia sem rótulo (tabela «O que mudou»).
- **Rótulos:** todos os campos têm `<label>` (categoria, descrição, fotografia) ou `<legend>` (grupos).
- **Estados distinguíveis sem cor:** cada estado tem símbolo e texto próprios («⏳ Por enviar», «✓ Criada», «🔗 Juntada», «↺ Já tinha comunicado», «⚠ Erro»), e as pendentes têm contorno tracejado.
- **Foco e teclado:** `:focus-visible` com contorno de 3 px. Com `Tab`, a ordem é categoria → descrição → fotografia → «Usar a minha localização» → «Comunicar» → «Sincronizar», e todos mostram o contorno.
- **Telemóvel:** `viewport` com `width=device-width`, botões com 44 px de altura, sem deslocamento horizontal. Captura num Pixel 7: `capturas/telemovel.png`.

## Justificação dos raios

Usámos os raios do enunciado, sem alterações. O raio tem de ser maior do que o erro típico do GPS (5 a 15 m na rua) e menor do que a distância entre dois problemas diferentes da mesma categoria. Na dúvida, preferimos um duplicado (que o cidadão vê nas candidatas e que os serviços juntam) a uma fusão errada (que faz desaparecer um problema).

| Categoria | Raio | Porquê |
| --------- | ---- | ------ |
| `buraco` | 15 m | é um objeto pontual e quem o comunica está em cima dele; 15 m cobre o erro do GPS, e dois buracos a mais de 15 m são, em regra, problemas diferentes |
| `semaforo` | 40 m | um cruzamento tem vários semáforos e o cidadão comunica de onde está, muitas vezes do outro lado; 40 m cobre um cruzamento urbano. O preço é fundir dois semáforos avariados do mesmo cruzamento (reflexão, pergunta 1) |
| `iluminacao` | 20 m | os candeeiros estão espaçados 25 a 35 m; 20 m cobre o erro do GPS sem chegar ao candeeiro seguinte |
| `sinalizacao` | 20 m | um sinal vê-se de longe e é comunicado a alguns metros; 20 m cobre essa distância sem juntar sinais de esquinas diferentes |
| `outro` | 10 m | a categoria mistura problemas muito diferentes; um raio pequeno evita juntar coisas que só têm em comum a categoria |

## Reflexão (4.8)

**1. Num cruzamento com quatro semáforos, um avariado e outro apagado são dois problemas, mas o raio de 40 m funde-os. Que informação adicional permitiria distingui-los sem pedir mais trabalho ao cidadão?**

A informação que já existe no telemóvel no momento da comunicação:
- **Para onde aponta a câmara.** Ao tirar a fotografia, a página pode ler a orientação do telemóvel (`DeviceOrientationEvent`, a bússola). Dois semáforos do mesmo cruzamento são fotografados de direções diferentes, por exemplo norte e leste. O servidor só fundiria comunicações com direções próximas.
- **A posição relativa dentro do cruzamento.** Com a precisão (`localizacao.precisao`) que já se guarda, comunicações com boa precisão (±5 m) em lados opostos do cruzamento, a 30 m uma da outra, podem ficar separadas mesmo dentro dos 40 m. Ou seja, o raio passa a depender da precisão.
- **A própria fotografia.** Duas fotografias de semáforos diferentes são diferentes; uma comparação simples (ou a triagem dos serviços) separa-as.

Quando a fusão automática não chega, a pergunta das candidatas já evita o erro com rede: nos cenários (c) e (e), «É esta» e «É outra» deram resultados diferentes no mesmo sítio. O problema fica nas comunicações feitas sem rede (cenário d), que o servidor decide sozinho.

**2. O contador `comunicacoes` mede a urgência? Que distorções pode ter, e como as mitigaria? Que muda com OAuth?**

Não mede a urgência: mede **quantos dispositivos diferentes** comunicaram o problema. Distorções:
- **Zonas com mais trânsito:** um buraco numa avenida movimentada recebe muitas comunicações; um semáforo apagado numa rua secundária, mais perigoso, recebe poucas.
- **Categorias diferentes:** um candeeiro apagado incomoda muitos durante semanas; um sinal de STOP caído é perigoso mas pouco reparado.
- **Identificadores anónimos falsos:** o `X-Cidadao` é só um UUID gerado no dispositivo. Limpar os dados do site, usar outro browser ou outro perfil gera um cidadão novo. Nos ensaios, cada perfil do Chromium contou como um cidadão diferente (cenários c e d: 2 e depois 3 comunicações, do mesmo computador). Um script pode inflacionar o contador à vontade.

Mitigação: tratar o contador como um sinal entre vários e não como prioridade:
- combinar com a gravidade da categoria e a antiguidade;
- normalizar pelo número habitual de comunicações da zona;
- limitar comunicações por IP num intervalo de tempo;
- dar mais peso às comunicações com fotografia;
- deixar a triagem final aos serviços.

Com OAuth, o contador passa a contar **contas** e não dispositivos. A mesma pessoa em dois browsers conta uma vez, e criar contas falsas custa mais do que gerar UUID. Não resolve as distorções de trânsito e de categoria, e há contas falsas na mesma. Fica, em troca, a recolha de mais um dado pessoal.

**3. No enunciado, as chaves de idempotência ficavam em memória. O que acontecia se o servidor reiniciasse entre a primeira tentativa perdida e a segunda? O que mudou com a coleção `ChaveIdempotencia` e o índice TTL, e o que acontece agora se a segunda tentativa chegar depois de a chave expirar?**

- **Chaves em memória (sprint 2):** o reinício apagava a chave. A segunda tentativa chegava como se fosse nova e **era executada outra vez**. A regra «cada cidadão conta uma vez» evita que o contador suba duas vezes: o servidor encontra a ocorrência que a primeira tentativa criou e responde `200 ja-comunicada`. Mas a resposta é **outra**: o cliente recebe «Já tinha comunicado» em vez de «Criada», sobre uma comunicação que ele próprio fez uma só vez. Perde-se também o `409`: uma tentativa com a mesma chave e outro corpo já não é detetada.
- **Coleção `ChaveIdempotencia` (sprint 3):** a chave, o corpo e a resposta ficam no MongoDB e sobrevivem ao reinício. A segunda tentativa recebe a **mesma** resposta, com `Idempotent-Replayed: true`. Está confirmado pelo teste 14 (reiniciar o servidor e repetir) e pelo cenário (f). O índice único `{ cidadao, chave }` garante ainda que dois pedidos com a mesma chave ao mesmo tempo dão um só efeito (teste 17).
- **Depois de a chave expirar (TTL de 24 h):** o MongoDB apaga o documento. A remoção é feita por uma tarefa que corre a cada 60 s, por isso pode ser um pouco depois das 24 h. Uma tentativa que chegue depois volta ao caso do sprint 2: é tratada como nova. O contador continua protegido pela regra «uma vez por cidadão», mas a resposta passa a `ja-comunicada`. Se entretanto a ocorrência tiver sido resolvida, o resultado é outro: um `POST /ocorrencias` cria uma ocorrência nova, e um reforço dá `410`. Na prática, isto só acontece a uma pendente que esteja mais de 24 h sem conseguir ligação **depois** de o servidor já a ter recebido uma vez.

**4. Que dados pessoais recolhe o Reporta? Que medidas exigiria o RGPD?**

Dados pessoais recolhidos:
- **Fotografias:** podem mostrar rostos, matrículas, fachadas e o interior de casas.
- **Localização exata com hora:** junta ao mesmo `X-Cidadao` as comunicações de uma pessoa e mostra por onde ela anda (casa, trabalho, percursos).
- **O `X-Cidadao`:** é um identificador **pseudónimo**, mas continua a ser um dado pessoal, porque liga as comunicações de uma pessoa.
- **A descrição livre:** pode conter nomes («o carro do vizinho do 3.º»).
- **O IP:** fica nos registos do servidor.
- **Com OAuth:** a identidade da conta (nome, identificador e, conforme o fornecedor, o email).

Medidas que o RGPD exigiria:
- **Base legal e informação:** indicar a base de tratamento (interesse público, sendo um serviço municipal) e mostrar um aviso de privacidade antes da primeira comunicação: que dados se guardam, para quê, durante quanto tempo e quem os vê.
- **Minimização:**
  - guardar só o necessário. A redução da fotografia no canvas **já retira os metadados EXIF**, incluindo as coordenadas GPS e o modelo do telemóvel;
  - não publicar as fotografias: hoje `GET …/fotografia` é público, e só os serviços as deviam ver;
  - desfocar rostos e matrículas antes de as mostrar a outros cidadãos;
  - não devolver nas respostas a lista de cidadãos que comunicaram (já não sai na API).
- **Prazos de conservação:** apagar fotografias e identificadores algum tempo depois de a ocorrência ser resolvida, por exemplo com um índice TTL como o das chaves.
- **Direitos dos titulares:** permitir consultar e apagar as próprias comunicações (por `X-Cidadao` ou pela conta).
- **Segurança:** HTTPS, `ADMIN_TOKEN` forte e fora do repositório, acesso restrito à base, cópias de segurança cifradas.
- **Responsabilidade:**
  - registo das atividades de tratamento;
  - avaliação de impacto, porque há recolha sistemática de localização;
  - encarregado de proteção de dados do município;
  - contrato com o subcontratante se a base estiver alojada fora, por exemplo no MongoDB Atlas, preferindo uma região na UE.

## Entrega

- **Repositório:** sem `node_modules/` nem `.env` (`servidor/.gitignore`); `.env.exemplo` com todas as variáveis usadas (`PORTO`, `MONGODB_URI`, `ADMIN_TOKEN`, `SIMULAR_PERDA_RESPOSTA`, `SIMULAR_503`), sem valores reais; `package.json` só com `express` e `mongoose`; no cliente, só o Leaflet (`public/vendor/leaflet`).
- **Ensaio num clone limpo:** um repositório com os ficheiros a entregar, a tag `entrega-final` e um `git clone --branch entrega-final` para uma pasta nova. Depois, `copy .env.exemplo .env` (com `MONGODB_URI` e `ADMIN_TOKEN` preenchidos), `npm install` (0 vulnerabilidades) e `node --env-file=.env servidor.js` → `MongoDB: … (0 ocorrências)`. O **T1 deu `201 criada`**. O clone tinha 52 ficheiros, sem `node_modules/` nem `.env`.
- **Vídeo** (até 3 minutos, cenários (b), (d) e (f)):(ordem do video: f, b,d) https://drive.google.com/drive/folders/1BpCWCcd-Zn886kfdY5LCFih4Ht0EQEAZ?usp=sharing
- **Tag:** no commit a entregar, dentro do prazo:

```
git add -A
git commit -m "Reporta: entrega final"
git tag entrega-final
git push origin main          (ou o nome do vosso ramo principal)
git push origin entrega-final
```

## Critérios de aceitação

| Critério | Evidência |
| -------- | --------- |
| Num clone limpo da tag `entrega-final`, arranca com `npm install` e `node --env-file=.env servidor.js` | «Entrega»: ensaio num clone limpo, T1 → `201` |
| Sem `node_modules/`, `.env` nem segredos; `package.json` só com `express` e `mongoose`; cliente só com Leaflet | `.gitignore`; `git ls-files`; `package.json` |
| `reporta.openapi.yaml` 1.0.0 válido e igual ao servidor final | «Contrato revisto»: swagger-parser válido, 29/29 respostas conformes |
| T1–T7 e cenários (a)–(i) dão os resultados registados | «Testes T1 a T7» e «Cenários (a) a (i)», versão final |
| `registo.md` completo | diagnóstico inicial (sprint 1), tabela da 4.1 (sprint 1), «Antes de avançar» de 4.1, 4.2 e o revisto com MongoDB (sprints 1, 2 e 3), justificação dos raios, T1–T7, cenários com capturas, tabela de gatilhos (sprint 3), reflexão 4.8 e «Arranque do zero» (início) |
| Vídeo até 3 minutos com (b), (d) e (f) | *a gravar pelo grupo* |
| Usa-se no telemóvel; estados distinguíveis sem cor | «Acessibilidade e telemóvel»: Lighthouse 100, `telemovel.png` |
