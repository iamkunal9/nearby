// Counts visits to the public site with Cloudflare Web Analytics, which sets no
// cookies. Self-hosted copies and local development report nothing.
if (location.hostname === "nearby.iamkunal9.in") {
  const script = document.createElement("script");
  script.type = "module";
  script.src = "https://static.cloudflareinsights.com/beacon.min.js";
  // The app is a single page: a change of address in it is not another visit.
  script.dataset.cfBeacon = JSON.stringify({ token: "323a4dccf7c24a7f84837eacbbce7875", spa: false });
  document.head.append(script);
}
