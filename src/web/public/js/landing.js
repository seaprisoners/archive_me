const params = new URLSearchParams(window.location.search);
if (params.has('error')) {
  document.getElementById('login-error').hidden = false;
}
