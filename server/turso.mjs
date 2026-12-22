/*
 * Banco remoto no Turso/libSQL com a mesma interface sincrona usada do node:sqlite
 * (exec, prepare().get/all/run, close). O pacote "libsql" so e carregado quando
 * TURSO_DATABASE_URL esta definida; instalacoes locais nao precisam dele.
 */
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);

// Conexao remota ociosa expira no servidor: nesse caso o comando nao rodou e pode repetir.
const STREAM_EXPIRED = /stream not found|stream expired|invalid baton|STREAM_EXPIRED/i;

export function openTurso(url, authToken, Database = require("libsql")) {
  const connect = () => new Database(url, { authToken });
  let conn = connect();
  let inTransaction = false;

  const run = (fn) => {
    try {
      return fn(conn);
    } catch (err) {
      // Dentro de transacao nao repete: o que veio antes se perdeu junto com a conexao.
      if (!STREAM_EXPIRED.test(String(err?.message))) throw err;
      const lostTransaction = inTransaction;
      inTransaction = false;
      conn = connect();
      if (lostTransaction) throw err;
      return fn(conn);
    }
  };

  const clean = (row) => {
    if (row && typeof row === "object") delete row._metadata;
    return row;
  };

  return {
    exec(sql) {
      const verb = sql.trim().split(/[\s;]+/)[0].toUpperCase();
      // ROLLBACK de uma transacao que ja caiu nao deve esconder o erro original.
      if (verb === "ROLLBACK" && !inTransaction) return;
      run((c) => c.exec(sql));
      if (verb === "BEGIN") inTransaction = true;
      if (verb === "COMMIT" || verb === "ROLLBACK") inTransaction = false;
    },
    prepare(sql) {
      return {
        get: (...args) => clean(run((c) => c.prepare(sql).get(...args))),
        all: (...args) => run((c) => c.prepare(sql).all(...args)).map(clean),
        run: (...args) => run((c) => c.prepare(sql).run(...args)),
      };
    },
    close() {
      conn.close();
    },
  };
}
