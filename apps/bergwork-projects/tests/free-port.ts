// Freier Port für einen Mock-Graph je Test (statt fester Nummern): ein Mock, der von einem früheren oder parallelen Lauf
// noch auf einem festen Port lief, antwortete sonst an Stelle des eigenen – mit fremdem Zustand („schon eingerichtet“).
import { createServer } from "node:net";

export function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.unref();
    srv.on("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const address = srv.address();
      const port = typeof address === "object" && address ? address.port : 0;
      srv.close(() => (port ? resolve(port) : reject(new Error("kein freier Port"))));
    });
  });
}
