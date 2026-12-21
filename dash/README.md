# Dashboard de clientes da Acesso

Painel de acompanhamento de resultados, com visualização por operação e carteira, fórmulas de métricas e histórico de alterações.

## Código

- `index.html` e `app.js` contêm as telas e interações.
- `motor.js` calcula as fórmulas.
- `coleta.js` prepara consultas e processa os resultados dos conectores.
- `supabase-store.js` oferece autenticação, acesso às coleções e gravação transacional no Supabase.

## Executar no navegador

Na raiz do projeto, execute `python -m http.server 8080 --directory dash` e abra `http://localhost:8080`.

Entre com o e-mail e a senha de uma conta Supabase Auth já autorizada na tabela `dashboard_members`. Também é possível solicitar um link de acesso por e-mail, desde que o endereço usado para abrir o painel esteja cadastrado na lista de URLs de redirecionamento permitidas do Supabase Auth. A chave usada pelo navegador é publicável. O acesso aos resultados depende da sessão autenticada e das regras de Row Level Security (RLS).

O painel lê as coleções `dashboard_ops`, `dashboard_valores` e `dashboard_lotes`, e grava alterações agrupadas por meio da função `dashboard_commit`. A versão web permite edição manual e exportação de resultados em CSV. Os conectores e a interpretação automática de arquivos continuam disponíveis no ambiente Claude; a versão web independente ainda requer integrações de backend próprias para essas operações.

## Banco de dados

Os scripts em `../processamento/` permitem migrar o SQLite histórico e os documentos exportados do painel atual para o Supabase. A estrutura do painel web, suas permissões e a função de gravação estão em `dashboard_supabase.sql`. Em um banco novo, aplique essa estrutura antes de importar os documentos do painel. Execute os scripts Python com `--help` para consultar seu uso. A conexão PostgreSQL é fornecida localmente durante a execução.

Os dados, credenciais, configurações de clientes e fontes tipográficas licenciadas são mantidos fora do repositório público.
