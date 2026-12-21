"""Importa os documentos exportados do painel atual para o Supabase."""

import argparse
import json
from pathlib import Path
import sys

from migrar_supabase import (
    MigrationError,
    create_private_schema,
    supabase_connection,
    verify_private_schema,
)


SCHEMA = "painel"
COLLECTIONS = ("ops", "valores", "lotes")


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

        create_private_schema(cursor, SCHEMA)
        for collection in COLLECTIONS:
            table = sql.Identifier(SCHEMA, collection)
            cursor.execute(sql.SQL("""
                CREATE TABLE {} (
                    id TEXT PRIMARY KEY,
                    data JSONB NOT NULL CHECK (jsonb_typeof(data) = 'object')
                )
            """).format(table))
            with cursor.copy(sql.SQL("COPY {} (id, data) FROM STDIN").format(table)) as writer:
                for document in data[collection]:
                    writer.write_row((document["id"], Jsonb(document["data"])))
            cursor.execute(sql.SQL("ALTER TABLE {} ENABLE ROW LEVEL SECURITY").format(table))

        verify_private_schema(cursor, SCHEMA, counts)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("arquivo", type=Path, help="Arquivo JSON exportado do painel Claude.")
    parser.add_argument("--dry-run", action="store_true", help="Valide o arquivo sem conectar ao Supabase.")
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
        migrate(data, counts)
        print(f"Importação concluída e contagens verificadas no schema {SCHEMA}.")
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
