"""Importa os documentos exportados do painel atual para o Supabase."""

import argparse
import json
from pathlib import Path
import sys

from migrar_supabase import (
    MigrationError,
    supabase_connection,
)


COLLECTIONS = ("ops", "valores", "lotes")
TABLES = {name: f"dashboard_{name}" for name in COLLECTIONS}


def reject_constant(value):
    raise ValueError(f"Número inválido no JSON: {value}.")


def read_export(path):
    with path.open(encoding="utf-8-sig") as file:
        data = json.load(file, parse_constant=reject_constant)
    if not isinstance(data, dict):
        raise MigrationError("O arquivo deve ser um objeto JSON com ops, valores e lotes.")
    for collection in COLLECTIONS:
        documents = data.get(collection)
        if not isinstance(documents, list):
            raise MigrationError(f"Coleção {collection} ausente ou inválida.")
        if collection in ("ops", "valores") and not documents:
            raise MigrationError(f"A coleção {collection} está vazia.")

        ids = set()
        for number, document in enumerate(documents, start=1):
            if not isinstance(document, dict):
                raise MigrationError(f"Documento {number} de {collection} inválido.")
            identifier = document.get("id")
            if not isinstance(identifier, str) or not identifier.strip() or not isinstance(document.get("data"), dict):
                raise MigrationError(f"Documento {number} de {collection} precisa ter id de texto e data como objeto.")
            if identifier in ids:
                raise MigrationError(f"ID duplicado no documento {number} de {collection}.")
            ids.add(identifier)

    return data


def migrate(data, counts):
    with supabase_connection() as target, target.cursor() as cursor:
        from psycopg import sql
        from psycopg.types.json import Jsonb

        tables = {name: sql.Identifier("public", TABLES[name]) for name in COLLECTIONS}
        for collection in COLLECTIONS:
            cursor.execute(
                "SELECT relrowsecurity FROM pg_class WHERE oid = to_regclass(%s)",
                (f"public.{TABLES[collection]}",),
            )
            if cursor.fetchone() != (True,):
                raise MigrationError("Aplique dashboard_supabase.sql antes de importar.")

        cursor.execute(
            sql.SQL("LOCK TABLE {} IN SHARE ROW EXCLUSIVE MODE").format(
                sql.SQL(", ").join(tables.values())
            )
        )
        for collection in COLLECTIONS:
            cursor.execute(sql.SQL("SELECT count(*) FROM {}").format(tables[collection]))
            if cursor.fetchone()[0] != 0:
                raise MigrationError("O painel já contém dados. A importação inicial foi interrompida.")

        for collection in COLLECTIONS:
            with cursor.copy(sql.SQL("COPY {} (id, data, source_metadata) FROM STDIN").format(tables[collection])) as writer:
                for document in data[collection]:
                    metadata = {key: value for key, value in document.items() if key not in ("id", "data")}
                    writer.write_row((document["id"], Jsonb(document["data"]), Jsonb(metadata)))
            cursor.execute(sql.SQL("SELECT id, data, source_metadata FROM {}").format(tables[collection]))
            loaded = {identifier: (body, metadata) for identifier, body, metadata in cursor.fetchall()}
            expected = {
                document["id"]: (
                    document["data"],
                    {key: value for key, value in document.items() if key not in ("id", "data")},
                )
                for document in data[collection]
            }
            if len(loaded) != counts[collection] or loaded != expected:
                raise MigrationError(f"Conteúdo divergente em {collection}.")


def write_mcp_sql(data, path):
    payload = json.dumps({name: data[name] for name in COLLECTIONS}, ensure_ascii=True, separators=(",", ":"))
    tag = "$dados_painel$"
    while tag in payload:
        tag = tag[:-1] + "_$"
    block = "$importar_painel$"
    while block in payload:
        block = block[:-1] + "_$"

    lines = [
        f"DO {block}",
        f"DECLARE payload jsonb := {tag}{payload}{tag}::jsonb;",
        "BEGIN",
        "    LOCK TABLE public.dashboard_ops, public.dashboard_valores, public.dashboard_lotes IN SHARE ROW EXCLUSIVE MODE;",
    ]
    for collection, table in TABLES.items():
        lines.extend([
            f"    IF EXISTS (SELECT 1 FROM public.{table}) THEN",
            "        RAISE EXCEPTION 'O painel ja contem dados.';",
            "    END IF;",
        ])
    for collection, table in TABLES.items():
        lines.extend([
            f"    INSERT INTO public.{table}(id, data, source_metadata)",
            f"    SELECT doc->>'id', doc->'data', doc - 'id' - 'data' FROM jsonb_array_elements(payload->'{collection}') AS item(doc);",
            f"    IF (SELECT count(*) FROM public.{table}) <> jsonb_array_length(payload->'{collection}')",
            "       OR EXISTS (",
            f"           SELECT 1 FROM jsonb_array_elements(payload->'{collection}') AS item(doc)",
            f"           LEFT JOIN public.{table} AS stored ON stored.id = doc->>'id'",
            "           WHERE stored.data IS DISTINCT FROM doc->'data'",
            "              OR stored.source_metadata IS DISTINCT FROM doc - 'id' - 'data'",
            "       ) THEN",
            f"        RAISE EXCEPTION 'Conteudo divergente em {collection}.';",
            "    END IF;",
        ])
    lines.extend(["END;", f"{block};", ""])
    path.write_text("\n".join(lines), encoding="ascii")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("arquivo", type=Path, help="Arquivo JSON exportado do painel Claude.")
    options = parser.add_mutually_exclusive_group()
    options.add_argument("--dry-run", action="store_true", help="Valide o arquivo sem conectar ao Supabase.")
    options.add_argument("--sql-output", type=Path, help="Gere SQL local privado para importar via MCP.")
    args = parser.parse_args()

    try:
        data = read_export(args.arquivo)
        counts = {name: len(data[name]) for name in COLLECTIONS}
        print("Documentos validados:")
        for name, count in counts.items():
            print(f"  {name}: {count}")
        if args.dry_run:
            print("Validação local concluída.")
            return 0
        if args.sql_output:
            write_mcp_sql(data, args.sql_output)
            print(f"SQL de importação gerado ({args.sql_output.stat().st_size} bytes).")
            return 0
        migrate(data, counts)
        print("Importação concluída e conteúdo verificado nas tabelas do dashboard.")
        return 0
    except json.JSONDecodeError as exc:
        print(f"Erro: JSON inválido na linha {exc.lineno}, coluna {exc.colno}.", file=sys.stderr)
        return 1
    except (MigrationError, OSError, ValueError) as exc:
        print(f"Erro: {exc}", file=sys.stderr)
        return 1
    except KeyboardInterrupt:
        print("Importação interrompida.", file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
