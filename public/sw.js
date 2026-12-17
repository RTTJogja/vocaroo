// Never cache authenticated recordings, even on a shared browser.
self.addEventListener("fetch", (event) => {
  if (event.request.mode === "navigate")
    event.respondWith(
      fetch(event.request).catch(
        () =>
          new Response("Reconnect to Tailscale to open Vocaroo.", {
            headers: { "Content-Type": "text/plain" },
          }),
      ),
    );
});
