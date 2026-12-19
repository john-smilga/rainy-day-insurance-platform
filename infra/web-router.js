// Runs in CloudFront on every request, before it picks a file or calls the API.

function queryOf(querystring) {
  var parts = [];
  Object.keys(querystring).forEach(function (name) {
    var field = querystring[name];
    (field.multiValue || [field]).forEach(function (item) {
      parts.push(item.value === "" ? name : name + "=" + item.value);
    });
  });
  return parts.length > 0 ? "?" + parts.join("&") : "";
}

function isPage(uri) {
  if (uri === "/health" || uri.startsWith("/api/") || uri.startsWith("/assets/")) return false;
  return !uri.slice(uri.lastIndexOf("/") + 1).includes(".");
}

// CloudFront looks for a function with this name.
function handler(event) {
  var request = event.request;
  var host = request.headers.host ? request.headers.host.value : "";

  if (host.startsWith("www.")) {
    return {
      statusCode: 308,
      statusDescription: "Permanent Redirect",
      headers: { location: { value: "https://" + host.slice(4) + request.uri + queryOf(request.querystring) } },
    };
  }

  // The React app decides what to show for a page address, so every page is the same file.
  if (isPage(request.uri)) request.uri = "/index.html";
  return request;
}
