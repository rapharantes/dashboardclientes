# Dashboard de clientes da Acesso

Painel de acompanhamento de resultados, com visualização por operação e carteira, fórmulas de métricas e histórico de alterações.

## Código

- `index.html` e `app.js` contêm as telas e interações.
- `motor.js` calcula as fórmulas.
- `coleta.js` prepara consultas e processa os resultados dos conectores.

A versão atual usa a API de documentos e os conectores do ambiente Claude. A publicação independente requer integrar o banco e os conectores a um backend autenticado.

## Banco de dados

Os scripts em `../processamento/` permitem migrar o SQLite histórico e os documentos exportados do painel atual para schemas privados de um projeto Supabase. Execute cada script com `--help` para consultar seu uso. A conexão PostgreSQL é fornecida localmente durante a execução.

Os dados, credenciais, configurações de clientes e fontes tipográficas licenciadas são mantidos fora do repositório público.
