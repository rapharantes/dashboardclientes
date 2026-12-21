"""Migra a base SQLite para um schema PostgreSQL privado, em uma transação."""

import argparse
from contextlib import contextmanager
import getpass
import os
from pathlib import Path
import sqlite3
import sys
from urllib.parse import quote


DB = Path(__file__).resolve().parents[1] / "base_performance.sqlite"
SCHEMA = "acesso"
TABLES = (
    "fontes",
    "evidencias",
    "detalhes",
    "mcp_execucoes",
    "observacoes",
    "mcp_solicitacoes",
    "mcp_fatos_diarios",
)
VIEWS = ("vw_evolucao_mensal", "vw_mcp_acumulado_mensal")

# TEXT preserva datas, meses, IDs e documentos JSON como armazenados no SQLite.
# DOUBLE PRECISION mantém a precisão dos valores REAL originais (64 bits).
TABLE_SQL = """
CREATE TABLE fontes (
    cliente TEXT NOT NULL, gid TEXT NOT NULL, aba TEXT NOT NULL,
    url TEXT NOT NULL, faixa TEXT, modificado_em TEXT,
    PRIMARY KEY (cliente, gid)
);

CREATE TABLE evidencias (
    id TEXT PRIMARY KEY, cliente_id TEXT, unidade TEXT, periodo TEXT,
    indicador TEXT, valor DOUBLE PRECISION, inicio TEXT, fim TEXT,
    fonte TEXT, escopo TEXT, comparavel INTEGER, consulta TEXT, observacao TEXT
);

CREATE TABLE detalhes (
    cliente_id TEXT, aba TEXT, linha INTEGER, url TEXT, celulas_json TEXT,
    PRIMARY KEY (cliente_id, aba, linha)
);

CREATE TABLE mcp_execucoes (
    id TEXT PRIMARY KEY, coletado_em TEXT NOT NULL, importado_em TEXT NOT NULL
);

CREATE TABLE observacoes (
    id TEXT PRIMARY KEY, cliente TEXT, cliente_id TEXT, unidade TEXT,
    aba TEXT, sheet_id TEXT, celula TEXT, fonte TEXT, periodo TEXT,
    rotulo_periodo TEXT, inicio TEXT, fim TEXT, cobertura TEXT, linha INTEGER,
    metrica_id TEXT, metrica TEXT, indicador TEXT, grupo TEXT,
    unidade_medida TEXT, tipo TEXT, valor DOUBLE PRECISION, texto_planilha TEXT,
    formula TEXT, erro TEXT, nota TEXT, origem TEXT, registro TEXT,
    conferencia TEXT, valor_referencia DOUBLE PRECISION, referencia_id TEXT,
    delta DOUBLE PRECISION,
    FOREIGN KEY (cliente_id, sheet_id) REFERENCES fontes(cliente, gid),
    FOREIGN KEY (referencia_id) REFERENCES evidencias(id)
);

CREATE TABLE mcp_solicitacoes (
    execucao TEXT NOT NULL REFERENCES mcp_execucoes(id), consulta TEXT NOT NULL,
    inicio TEXT NOT NULL, fim TEXT NOT NULL, status TEXT NOT NULL,
    origem_json TEXT NOT NULL, mensagem TEXT, linhas INTEGER NOT NULL,
    PRIMARY KEY (execucao, consulta, inicio, fim)
);

CREATE TABLE mcp_fatos_diarios (
    consulta TEXT NOT NULL, cliente_id TEXT NOT NULL, cliente TEXT NOT NULL,
    operacao TEXT NOT NULL, data TEXT NOT NULL, metrica TEXT NOT NULL,
    rotulo TEXT NOT NULL, unidade_medida TEXT NOT NULL, valor DOUBLE PRECISION NOT NULL,
    fonte TEXT NOT NULL, conta TEXT NOT NULL, coletado_em TEXT NOT NULL,
    execucao TEXT NOT NULL REFERENCES mcp_execucoes(id),
    PRIMARY KEY (consulta, data, metrica)
);
"""

INDEX_AND_VIEW_SQL = """
CREATE INDEX idx_observacoes_auditoria ON observacoes(conferencia, cliente_id, periodo);
CREATE INDEX idx_observacoes_periodo ON observacoes(cliente_id, unidade, periodo, metrica_id);
CREATE INDEX ix_mcp_cliente_data ON mcp_fatos_diarios(cliente_id, operacao, data);

CREATE VIEW vw_evolucao_mensal WITH (security_invoker = true) AS
    SELECT o.*, e.fonte AS fonte_consultada, e.escopo AS escopo_consultado,
        e.inicio AS inicio_consultado, e.fim AS fim_consultado
    FROM observacoes o LEFT JOIN evidencias e ON e.id = o.referencia_id;

CREATE VIEW vw_mcp_acumulado_mensal WITH (security_invoker = true) AS
    SELECT consulta, cliente_id, cliente, operacao, substr(data, 1, 7) AS periodo,
        metrica, rotulo, unidade_medida, fonte, conta, SUM(valor) AS valor,
        SUM(1) AS dias, MIN(data) AS inicio, MAX(data) AS fim,
        MAX(coletado_em) AS coletado_em
    FROM mcp_fatos_diarios
    GROUP BY consulta, cliente_id, cliente, operacao, substr(data, 1, 7),
        metrica, rotulo, unidade_medida, fonte, conta;
"""


class MigrationError(Exception):
    pass


def check_source(source):
    if source.execute("PRAGMA quick_check").fetchone()[0] != "ok":
        raise MigrationError("Falha de integridade no SQLite.")
    if source.execute("PRAGMA foreign_key_check").fetchone() is not None:
        raise MigrationError("O SQLite contém referências inválidas.")
    objects = dict(source.execute("SELECT name, type FROM sqlite_master"))
    for name in TABLES:
        if objects.get(name) != "table":
            raise MigrationError(f"Tabela de origem ausente: {name}.")
    for name in VIEWS:
        if objects.get(name) != "view":
            raise MigrationError(f"View de origem ausente: {name}.")
    return {
        name: source.execute(f'SELECT count(*) FROM "{name}"').fetchone()[0]
        for name in (*TABLES, *VIEWS)
    }


def read_connection_uri():
    connection = os.environ.get("SUPABASE_DB_URL", "").strip()
    if not connection:
        if not sys.stdin.isatty():
            raise MigrationError("Execute em um terminal interativo ou defina SUPABASE_DB_URL.")
        connection = getpass.getpass("URI do Session pooler do Supabase (entrada oculta): ").strip()
    if not connection:
        raise MigrationError("A URI da conexão é obrigatória.")
    if "[YOUR-PASSWORD]" in connection:
        if not sys.stdin.isatty():
            raise MigrationError("A URI contém [YOUR-PASSWORD]. Execute em um terminal interativo.")
        password = getpass.getpass("Senha do banco Supabase (entrada oculta): ")
        if not password:
            raise MigrationError("A senha do banco é obrigatória.")
        connection = connection.replace("[YOUR-PASSWORD]", quote(password, safe=""))
    return connection


@contextmanager
def supabase_connection():
    try:
        import psycopg
    except ImportError:
        raise MigrationError('Instale a dependência com python -m pip install "psycopg[binary]".')

    connection = read_connection_uri()

    try:
        with psycopg.connect(connection, sslmode="require", connect_timeout=15) as target:
            yield target
    except psycopg.OperationalError:
        raise MigrationError("Falha de conexão com o Supabase. Confira a URI, a senha e o acesso ao Session pooler.")
    except psycopg.Error as exc:
        raise MigrationError(f"O PostgreSQL rejeitou a importação (SQLSTATE {exc.sqlstate or 'indisponível'}).")


def create_private_schema(cursor, schema):
    from psycopg import sql

    cursor.execute("SELECT to_regnamespace(%s)", (schema,))
    if cursor.fetchone()[0] is not None:
        raise MigrationError(f"O schema {schema} já existe. A importação requer um schema novo.")
    name = sql.Identifier(schema)
    cursor.execute(sql.SQL("CREATE SCHEMA {}").format(name))
    cursor.execute(sql.SQL("SET LOCAL search_path TO {}, pg_catalog").format(name))
    cursor.execute(sql.SQL("REVOKE ALL ON SCHEMA {} FROM PUBLIC, anon, authenticated, service_role").format(name))


def verify_private_schema(cursor, schema, counts):
    from psycopg import sql

    cursor.execute(sql.SQL("REVOKE ALL ON ALL TABLES IN SCHEMA {} FROM PUBLIC, anon, authenticated, service_role").format(sql.Identifier(schema)))
    for name, expected in counts.items():
        cursor.execute(sql.SQL("SELECT count(*) FROM {}").format(sql.Identifier(schema, name)))
        actual = cursor.fetchone()[0]
        if actual != expected:
            raise MigrationError(f"Contagem divergente em {name}: {actual} de {expected}.")


def migrate(source, counts):
    with supabase_connection() as target, target.cursor() as cursor:
        from psycopg import sql

        create_private_schema(cursor, SCHEMA)
        cursor.execute(TABLE_SQL)

        for table in TABLES:
            rows = source.execute(f'SELECT * FROM "{table}"')
            columns = [column[0] for column in rows.description]
            copy = sql.SQL("COPY {} ({}) FROM STDIN").format(
                sql.Identifier(SCHEMA, table),
                sql.SQL(", ").join(sql.Identifier(column) for column in columns),
            )
            with cursor.copy(copy) as writer:
                for row in rows:
                    writer.write_row(row)
            cursor.execute(sql.SQL("ALTER TABLE {} ENABLE ROW LEVEL SECURITY").format(sql.Identifier(table)))

        cursor.execute(INDEX_AND_VIEW_SQL)
        verify_private_schema(cursor, SCHEMA, counts)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--dry-run", action="store_true", help="Confira a base local sem conectar ao Supabase.")
    args = parser.parse_args()
    try:
        with sqlite3.connect(DB.as_uri() + "?mode=ro", uri=True) as source:
            source.execute("BEGIN")
            counts = check_source(source)
            print("Objetos da base SQLite validada:")
            for name, count in counts.items():
                print(f"  {name}: {count}")
            print(f"Total de registros nas tabelas: {sum(counts[name] for name in TABLES)}")
            if args.dry_run:
                print("Validação local concluída.")
                return 0
            migrate(source, counts)
        print(f"Importação concluída e contagens verificadas no schema {SCHEMA}.")
        return 0
    except (MigrationError, sqlite3.Error) as exc:
        print(f"Erro: {exc}", file=sys.stderr)
        return 1
    except KeyboardInterrupt:
        print("Importação interrompida.", file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
