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

function isApi(uri) {
  return uri === "/health" || uri.startsWith("/api/");
}

function isPage(uri) {
  if (isApi(uri) || uri.startsWith("/assets/")) return false;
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

  // All previews share one bucket, where each has a folder with the name of its pull request.
  var preview = /^(pr-[1-9][0-9]{0,4})\.preview\./.exec(host);
  if (preview && !isApi(request.uri)) request.uri = "/" + preview[1] + request.uri;
  return request;
}
