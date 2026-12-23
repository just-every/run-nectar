// In this play api.stripe.com is answered by the stand-in, and the script's clock is the play's; every other address is reached as usual.
const real = globalThis.fetch, rig = `http://127.0.0.1:${process.env.PLAY_PORT ?? 7100}`
globalThis.fetch = async (input, init) => {
  const request = new Request(input, init), url = new URL(request.url)
  if (url.hostname !== 'api.stripe.com') return real(input, init)
  return real(`${rig}/stripe${url.pathname}${url.search}`, { method: request.method, headers: request.headers, ...(request.method === 'POST' ? { body: await request.text() } : {}) })
}
const ahead = Number(await (await real(`${rig}/clock`)).text()), Real = Date, now = () => Real.now() + ahead
globalThis.Date = new Proxy(Real, {
  construct: (target, args, type) => Reflect.construct(target, args.length ? args : [now()], type),
  get: (target, name, receiver) => name === 'now' ? now : Reflect.get(target, name, receiver),
})
