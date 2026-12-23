// The old address, davy.<account>.workers.dev, now only redirects to davylamp.pages.dev, keeping the path and
// query. 308 keeps the method, so a form posted to the old address still reaches the API.
const TARGET = "https://davylamp.pages.dev";

export default {
  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    return Response.redirect(`${TARGET}${url.pathname}${url.search}`, 308);
  },
};
