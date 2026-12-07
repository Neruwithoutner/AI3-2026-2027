# Reporta · Registo

| Sprint | Conteúdo | Estado |
| ------ | -------- | ------ |
| 1 | contrato `reporta.openapi.yaml`, esqueleto do servidor (rotas a `501`) e da PWA | concluído |
| 2 | servidor: as 8 rotas de `/v1`, deteção de duplicados, idempotência, persistência em JSON | concluído (secção «Sprint 2» no fim) |

---

## Execução

```
cd servidor
npm install
cp .env.exemplo .env        # preencher ADMIN_TOKEN (as variáveis de ensaio ficam vazias)
node --env-file=.env servidor.js
npm test                    # testes dos critérios do sprint 2 (node:test, sem dependências)
```

# Sprint 2 · Servidor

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

**Se `procurarSemelhantes` lesse de uma base de dados com `await`:** o pedido da Ana pararia no `await`, o do Bruno faria a sua procura, e nenhum veria o outro. Nasceriam duas ocorrências. Seria preciso tratar um pedido de cada vez (uma fila ou um *lock*) ou fazer a procura e a escrita na mesma transação da base de dados.

## Critérios de aceitação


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

### 1. Nenhuma rota responde `501`; todas as respostas seguem o contrato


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
