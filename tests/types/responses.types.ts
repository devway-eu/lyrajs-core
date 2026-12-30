/**
 * Type-level tests (I17), checked by tests/TypedResults.test.ts with `tsc -p tests/types`.
 * Never run: each line must compile, each @ts-expect-error must be an error.
 * The answering methods return the response, so handlers and middlewares may return it, and a route method returning
 * it must not be declared `: void` (the 2.6.2 upgrade step).
 */
import { Controller } from "@/core/server/Controller"
import { createServer } from "@/core/server/LyraServer"
import { createRouter } from "@/core/server/Router"
import type { Middleware, NextFunction, Request, Response, RouteHandler } from "@/core/server/serverTypes"

const app = createServer()
const router = createRouter()

// Handlers returning the answer (arrow, async, early return), as before returning nothing
app.get("/a", (_req: Request, res: Response) => res.json({ ok: true }))
app.get("/b", async (_req: Request, res: Response) => res.status(201).send("created"))
router.get("/c", (req: Request, res: Response, next: NextFunction) => {
  if (!req.user) return res.status(401).json({ message: "Sign in" })
  next()
})
app.get("/d", (_req: Request, res: Response) => {
  res.json({ ok: true })
})
export const handler: RouteHandler = (_req, res) => res.redirect("/elsewhere")
export const middleware: Middleware = async (_req, res, next) => {
  if (Math.random() > 0.5) return res.status(403).json({ message: "No" })
  return next()
}

// "The answer when refused, else null": truthy for the caller once it answered
export const refusal = (res: Response): Response | null => res.status(403).json({ message: "Wrong password" })

export class ExampleController extends Controller {
  answers(): Response {
    return this.res.status(200).json({ ok: true })
  }

  helper(): Response {
    return this.forbidden("No")
  }

  async page(): Promise<Response> {
    return this.render("page.ejs", {})
  }

  unannotated() {
    return this.created({ id: 1 })
  }

  async mayFail(): Promise<Response | void> {
    try {
      return this.ok([])
    } catch (error) {
      return this.next(error)
    }
  }

  answersWithoutReturning(): void {
    this.res.json({ ok: true })
  }

  declaredVoid(): void {
    // @ts-expect-error -- a route method declared `: void` can't return the response: drop `: void` or declare Response
    return this.res.status(200).json({ ok: true })
  }
}
