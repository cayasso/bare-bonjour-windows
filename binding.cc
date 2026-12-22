#include <assert.h>
#include <bare.h>
#include <js.h>
#include <jstl.h>
#include <jstl/std.h>
#include <uv.h>

#include <windns.h>

#include <mutex>
#include <string>
#include <tuple>
#include <unordered_map>
#include <vector>

// The DNS-SD API of windns.h, documented at
// https://learn.microsoft.com/en-us/windows/win32/api/windns/. Microsoft
// documents that its callbacks are "invoked asynchronously" but not on which
// thread, so they are taken to arrive on any thread at any time, even before
// the call that starts them returns.

using bare_bonjour_windows_txt_t = std::vector<std::tuple<std::string, std::string>>;

using bare_bonjour_windows__on_register_fn = js_function_t<void, js_receiver_t, std::string>;
using bare_bonjour_windows__on_browse_fn = js_function_t<void, js_receiver_t, bool, std::string>;
using bare_bonjour_windows__on_resolve_fn = js_function_t<void, js_receiver_t, std::string, uint32_t, std::vector<std::string>, bare_bonjour_windows_txt_t>;
using bare_bonjour_windows__on_error_fn = js_function_t<void, js_receiver_t, std::string, std::string>;

enum {
  bare_bonjour_windows_kind_register,
  bare_bonjour_windows_kind_browse,
  bare_bonjour_windows_kind_resolve,
};

static const char *bare_bonjour_windows__syscalls[] = {"DnsServiceRegister", "DnsServiceBrowse", "DnsServiceResolve"};

struct bare_bonjour_windows_event_t {
  DWORD status;

  // Browse: whether the service is there or went away. Register and browse:
  // the full instance name. Resolve: the host.
  bool add;
  std::string name;

  uint32_t port;
  std::vector<std::string> addresses;
  bare_bonjour_windows_txt_t txt;
};

// A registration, a browse or a resolve. Once closed it calls JS no more, and
// it's deleted once the system owes it no callback.
struct bare_bonjour_windows_t {
  uv_async_t async;

  int kind;
  uintptr_t id;

  DNS_SERVICE_CANCEL cancel;
  std::wstring query;
  DNS_SERVICE_BROWSE_REQUEST browse;
  DNS_SERVICE_RESOLVE_REQUEST resolve;
  DNS_SERVICE_REGISTER_REQUEST registration;
  PDNS_SERVICE_INSTANCE instance;

  // Guarded by bare_bonjour_windows__lock, as the system threads use them.
  std::vector<bare_bonjour_windows_event_t> events;
  bool pending;
  bool registered;
  bool deregistering;
  bool closed;
  bool detached;

  js_env_t *env;
  js_ref_t *ctx;
  js_ref_t *on_result;
  js_ref_t *on_error;

  js_deferred_teardown_t *teardown;
};

// The system gets an id as its context, never a pointer, and a callback finds
// its handle here under the lock, so a callback that comes late, or one
// Microsoft doesn't document, finds nothing to touch.
static std::mutex bare_bonjour_windows__lock;
static std::unordered_map<uintptr_t, bare_bonjour_windows_t *> bare_bonjour_windows__handles;
static uintptr_t bare_bonjour_windows__next_id = 1;

static struct {
  decltype(&DnsServiceRegister) register_;
  decltype(&DnsServiceDeRegister) deregister;
  decltype(&DnsServiceBrowse) browse;
  decltype(&DnsServiceBrowseCancel) browse_cancel;
  decltype(&DnsServiceResolve) resolve;
  decltype(&DnsServiceResolveCancel) resolve_cancel;
  decltype(&DnsServiceConstructInstance) construct_instance;
  decltype(&DnsServiceFreeInstance) free_instance;
} bare_bonjour_windows__api;

// The DNS-SD functions are looked up when first needed, so that the addon
// still loads where dnsapi.dll lacks them and reports SERVICE_UNAVAILABLE.
static bool
bare_bonjour_windows__load_api() {
  auto &api = bare_bonjour_windows__api;

  // Loaded already, as the addon links dnsapi.lib.
  HMODULE dnsapi = GetModuleHandleW(L"dnsapi.dll");

#define V(field, name) api.field = reinterpret_cast<decltype(api.field)>(GetProcAddress(dnsapi, name));
  V(register_, "DnsServiceRegister")
  V(deregister, "DnsServiceDeRegister")
  V(browse, "DnsServiceBrowse")
  V(browse_cancel, "DnsServiceBrowseCancel")
  V(resolve, "DnsServiceResolve")
  V(resolve_cancel, "DnsServiceResolveCancel")
  V(construct_instance, "DnsServiceConstructInstance")
  V(free_instance, "DnsServiceFreeInstance")
#undef V

  return api.register_ && api.deregister && api.browse && api.browse_cancel && api.resolve && api.resolve_cancel && api.construct_instance && api.free_instance;
}

static std::wstring
bare_bonjour_windows__to_wide(const std::string &value) {
  // UTF-16 never takes more units than UTF-8 takes bytes.
  std::wstring result(value.size(), L'\0');

  result.resize(MultiByteToWideChar(CP_UTF8, 0, value.data(), static_cast<int>(value.size()), result.data(), static_cast<int>(result.size())));

  return result;
}

static std::string
bare_bonjour_windows__to_utf8(const wchar_t *value) {
  if (value == nullptr) return {};

  int len = static_cast<int>(wcslen(value));

  // UTF-8 takes at most 3 bytes per UTF-16 unit.
  std::string result(len * 3, '\0');

  result.resize(WideCharToMultiByte(CP_UTF8, 0, value, len, result.data(), static_cast<int>(result.size()), nullptr, nullptr));

  return result;
}

// Maps a status onto the codes shared by every bare-bonjour package. Microsoft
// doesn't document which statuses these calls return; these are the Win32
// errors for a refused call and for a missing or stopped service.
static const char *
bare_bonjour_windows__code(int kind, DWORD status) {
  switch (status) {
  case ERROR_ACCESS_DENIED:
    return "LOCAL_NETWORK_DENIED";
  case ERROR_PROC_NOT_FOUND:
  case ERROR_CALL_NOT_IMPLEMENTED:
  case ERROR_NOT_SUPPORTED:
  case ERROR_SERVICE_NOT_ACTIVE:
  case ERROR_SERVICE_DISABLED:
  case RPC_S_SERVER_UNAVAILABLE:
  case EPT_S_NOT_REGISTERED:
    return "SERVICE_UNAVAILABLE";
  default:
    return kind == bare_bonjour_windows_kind_register ? "ADVERTISE_FAILED" : "BROWSE_FAILED";
  }
}

static std::string
bare_bonjour_windows__message(int kind, DWORD status) {
  std::string syscall = bare_bonjour_windows__syscalls[kind];

  if (status == ERROR_PROC_NOT_FOUND) return syscall + " is not available, DNS-SD needs Windows 10 version 1809 or later";

  return syscall + " failed (" + std::to_string(status) + ")";
}

static void
bare_bonjour_windows__throw(js_env_t *env, int kind, DWORD status) {
  int err = js_throw_error(env, bare_bonjour_windows__code(kind, status), bare_bonjour_windows__message(kind, status).c_str());
  assert(err == 0);
}

// Called with the lock held.
static void
bare_bonjour_windows__collect(bare_bonjour_windows_t *self) {
  if (!self->detached || self->pending) return;

  bare_bonjour_windows__handles.erase(self->id);

  if (self->instance) bare_bonjour_windows__api.free_instance(self->instance);

  delete self;
}

// Called with the lock held, once closed.
static bool
bare_bonjour_windows__should_deregister(bare_bonjour_windows_t *self) {
  if (!self->registered) return false;

  self->registered = false;
  self->deregistering = true;
  self->pending = true;

  return true;
}

// Called without the lock, as the system may call back before it returns.
static void
bare_bonjour_windows__deregister(bare_bonjour_windows_t *self) {
  // A pending deregistration calls back once it completes.
  if (bare_bonjour_windows__api.deregister(&self->registration, nullptr) == DNS_REQUEST_PENDING) return;

  std::lock_guard<std::mutex> guard(bare_bonjour_windows__lock);

  self->pending = false;

  bare_bonjour_windows__collect(self);
}

// Runs on a system thread.
static void
bare_bonjour_windows__push(PVOID context, bare_bonjour_windows_event_t event) {
  bare_bonjour_windows_t *self;

  {
    std::lock_guard<std::mutex> guard(bare_bonjour_windows__lock);

    auto it = bare_bonjour_windows__handles.find(reinterpret_cast<uintptr_t>(context));

    if (it == bare_bonjour_windows__handles.end()) return;

    self = it->second;

    switch (self->kind) {
    case bare_bonjour_windows_kind_register:
      // Each callback answers the one call in flight, to register or to
      // deregister.
      self->pending = false;
      self->registered = !self->deregistering && event.status == ERROR_SUCCESS;
      break;

    case bare_bonjour_windows_kind_browse:
      // A cancelled browse calls back once more, with ERROR_CANCELLED.
      if (event.status == ERROR_CANCELLED) self->pending = false;
      break;

    case bare_bonjour_windows_kind_resolve:
      self->pending = false;
      break;
    }

    if (!self->closed) {
      self->events.push_back(std::move(event));

      int err = uv_async_send(&self->async);
      assert(err == 0);

      return;
    }

    // Closed while registering, so a registration that lands now has no owner.
    if (!bare_bonjour_windows__should_deregister(self)) {
      bare_bonjour_windows__collect(self);

      return;
    }
  }

  bare_bonjour_windows__deregister(self);
}

template <typename... A>
static void
bare_bonjour_windows__call(bare_bonjour_windows_t *self, js_ref_t *ref, A... args) {
  int err;

  js_env_t *env = self->env;

  js_handle_scope_t *scope;
  err = js_open_handle_scope(env, &scope);
  assert(err == 0);

  js_value_t *ctx;
  err = js_get_reference_value(env, self->ctx, &ctx);
  assert(err == 0);

  js_value_t *function;
  err = js_get_reference_value(env, ref, &function);
  assert(err == 0);

  err = js_call_function_with_checkpoint(env, js_function_t<void, js_receiver_t, A...>(function), js_receiver_t(ctx), args...);
  assert(err != js_pending_exception);

  err = js_close_handle_scope(env, scope);
  assert(err == 0);
}

static void
bare_bonjour_windows__on_async(uv_async_t *handle) {
  auto self = reinterpret_cast<bare_bonjour_windows_t *>(handle);

  std::vector<bare_bonjour_windows_event_t> events;

  {
    std::lock_guard<std::mutex> guard(bare_bonjour_windows__lock);

    events.swap(self->events);
  }

  for (auto &event : events) {
    // A listener may have closed it.
    if (self->closed) return;

    if (event.status != ERROR_SUCCESS) {
      bare_bonjour_windows__call(self, self->on_error, std::string(bare_bonjour_windows__code(self->kind, event.status)), bare_bonjour_windows__message(self->kind, event.status));
    } else if (self->kind == bare_bonjour_windows_kind_register) {
      bare_bonjour_windows__call(self, self->on_result, event.name);
    } else if (self->kind == bare_bonjour_windows_kind_browse) {
      bare_bonjour_windows__call(self, self->on_result, event.add, event.name);
    } else {
      bare_bonjour_windows__call(self, self->on_result, event.name, event.port, event.addresses, event.txt);
    }
  }
}

static void
bare_bonjour_windows__on_close(uv_handle_t *handle) {
  auto self = reinterpret_cast<bare_bonjour_windows_t *>(handle);

  int err;

  js_env_t *env = self->env;

  js_deferred_teardown_t *teardown = self->teardown;

  err = js_delete_reference(env, self->on_error);
  assert(err == 0);

  err = js_delete_reference(env, self->on_result);
  assert(err == 0);

  err = js_delete_reference(env, self->ctx);
  assert(err == 0);

  {
    std::lock_guard<std::mutex> guard(bare_bonjour_windows__lock);

    self->detached = true;

    bare_bonjour_windows__collect(self);
  }

  err = js_finish_deferred_teardown_callback(teardown);
  assert(err == 0);
}

// Never waits for the system, so neither destroy() nor exit does.
static void
bare_bonjour_windows__close(bare_bonjour_windows_t *self) {
  bool deregister, cancel;

  {
    std::lock_guard<std::mutex> guard(bare_bonjour_windows__lock);

    if (self->closed) return;

    self->closed = true;

    deregister = bare_bonjour_windows__should_deregister(self);
    cancel = self->kind != bare_bonjour_windows_kind_register && self->pending;

    // Microsoft documents no callback after DnsServiceResolveCancel.
    if (self->kind == bare_bonjour_windows_kind_resolve) self->pending = false;
  }

  if (deregister) {
    bare_bonjour_windows__deregister(self);
  } else if (cancel && self->kind == bare_bonjour_windows_kind_browse) {
    if (bare_bonjour_windows__api.browse_cancel(&self->cancel) != ERROR_SUCCESS) {
      std::lock_guard<std::mutex> guard(bare_bonjour_windows__lock);

      self->pending = false;
    }
  } else if (cancel) {
    bare_bonjour_windows__api.resolve_cancel(&self->cancel);
  }

  uv_close(reinterpret_cast<uv_handle_t *>(&self->async), bare_bonjour_windows__on_close);
}

static void
bare_bonjour_windows__on_teardown(js_deferred_teardown_t *, void *data) {
  bare_bonjour_windows__close(static_cast<bare_bonjour_windows_t *>(data));
}

template <typename F>
static bare_bonjour_windows_t *
bare_bonjour_windows__create(js_env_t *env, int kind, js_object_t ctx, F on_result, bare_bonjour_windows__on_error_fn on_error) {
  int err;

  static bool available = bare_bonjour_windows__load_api();

  if (!available) {
    bare_bonjour_windows__throw(env, kind, ERROR_PROC_NOT_FOUND);

    return nullptr;
  }

  auto self = new bare_bonjour_windows_t();

  self->kind = kind;
  self->pending = true;
  self->env = env;

  err = js_create_reference(env, static_cast<js_value_t *>(ctx), 1, &self->ctx);
  assert(err == 0);

  err = js_create_reference(env, static_cast<js_value_t *>(on_result), 1, &self->on_result);
  assert(err == 0);

  err = js_create_reference(env, static_cast<js_value_t *>(on_error), 1, &self->on_error);
  assert(err == 0);

  err = js_add_deferred_teardown_callback(env, bare_bonjour_windows__on_teardown, self, &self->teardown);
  assert(err == 0);

  uv_loop_t *loop;
  err = js_get_env_loop(env, &loop);
  assert(err == 0);

  err = uv_async_init(loop, &self->async, bare_bonjour_windows__on_async);
  assert(err == 0);

  // Added before the system call, which may call back before it returns.
  std::lock_guard<std::mutex> guard(bare_bonjour_windows__lock);

  self->id = bare_bonjour_windows__next_id++;

  bare_bonjour_windows__handles.emplace(self->id, self);

  return self;
}

static js_external_t<bare_bonjour_windows_t>
bare_bonjour_windows__start(js_env_t *env, bare_bonjour_windows_t *self, DWORD status) {
  int err;

  if (status != DNS_REQUEST_PENDING) {
    {
      std::lock_guard<std::mutex> guard(bare_bonjour_windows__lock);

      self->pending = false;
    }

    bare_bonjour_windows__throw(env, self->kind, status);

    bare_bonjour_windows__close(self);

    return {};
  }

  js_external_t<bare_bonjour_windows_t> result;
  err = js_create_external(env, self, result);
  assert(err == 0);

  return result;
}

static VOID WINAPI
bare_bonjour_windows__on_register(DWORD status, PVOID context, PDNS_SERVICE_INSTANCE instance) {
  bare_bonjour_windows_event_t event{status};

  // The instance is ours to free.
  if (instance) {
    event.name = bare_bonjour_windows__to_utf8(instance->pszInstanceName);

    bare_bonjour_windows__api.free_instance(instance);
  }

  bare_bonjour_windows__push(context, std::move(event));
}

static js_external_t<bare_bonjour_windows_t>
bare_bonjour_windows_register(
  js_env_t *env,
  js_receiver_t,
  js_object_t ctx,
  bare_bonjour_windows__on_register_fn on_register,
  bare_bonjour_windows__on_error_fn on_error,
  std::string name,
  uint32_t port,
  bare_bonjour_windows_txt_t txt
) {
  // The host is this machine, as <computer name>.local.
  wchar_t computer[256];
  DWORD computer_len = 256;

  if (!GetComputerNameExW(ComputerNameDnsHostname, computer, &computer_len)) computer_len = 0;

  std::wstring host = std::wstring(computer, computer_len) + L".local";

  std::vector<std::wstring> strings;
  strings.reserve(txt.size() * 2);

  std::vector<PCWSTR> keys;
  std::vector<PCWSTR> values;

  for (auto &[key, value] : txt) {
    keys.push_back(strings.emplace_back(bare_bonjour_windows__to_wide(key)).c_str());
    values.push_back(strings.emplace_back(bare_bonjour_windows__to_wide(value)).c_str());
  }

  auto self = bare_bonjour_windows__create(env, bare_bonjour_windows_kind_register, ctx, on_register, on_error);

  if (self == nullptr) return {};

  self->instance = bare_bonjour_windows__api.construct_instance(
    bare_bonjour_windows__to_wide(name).c_str(),
    host.c_str(),
    nullptr,
    nullptr,
    static_cast<WORD>(port),
    0,
    0,
    static_cast<DWORD>(keys.size()),
    keys.data(),
    values.data()
  );

  if (self->instance == nullptr) return bare_bonjour_windows__start(env, self, ERROR_OUTOFMEMORY);

  // DnsServiceDeRegister takes this same request, so it lives with the handle.
  self->registration.Version = DNS_QUERY_REQUEST_VERSION1;
  self->registration.pServiceInstance = self->instance;
  self->registration.pRegisterCompletionCallback = bare_bonjour_windows__on_register;
  self->registration.pQueryContext = reinterpret_cast<PVOID>(self->id);

  return bare_bonjour_windows__start(env, self, bare_bonjour_windows__api.register_(&self->registration, nullptr));
}

static VOID WINAPI
bare_bonjour_windows__on_browse(DWORD status, PVOID context, PDNS_RECORD records) {
  if (status != ERROR_SUCCESS) bare_bonjour_windows__push(context, {status});

  // The DNS-SD API is wide only, so the records hold wide strings.
  for (auto record = reinterpret_cast<PDNS_RECORDW>(records); record; record = record->pNext) {
    if (record->wType != DNS_TYPE_PTR) continue;

    // Microsoft doesn't document how a removed service is reported. mDNS says
    // it goes with a goodbye record of TTL 0 (RFC 6762 §10.1), so a PTR of TTL
    // 0 is taken as the service going away.
    bare_bonjour_windows__push(context, {status, record->dwTtl != 0, bare_bonjour_windows__to_utf8(record->Data.PTR.pNameHost)});
  }

  // The records are ours to free.
  if (records) DnsRecordListFree(records, DnsFreeRecordList);
}

static js_external_t<bare_bonjour_windows_t>
bare_bonjour_windows_browse(
  js_env_t *env,
  js_receiver_t,
  js_object_t ctx,
  bare_bonjour_windows__on_browse_fn on_browse,
  bare_bonjour_windows__on_error_fn on_error,
  std::string query
) {
  auto self = bare_bonjour_windows__create(env, bare_bonjour_windows_kind_browse, ctx, on_browse, on_error);

  if (self == nullptr) return {};

  self->query = bare_bonjour_windows__to_wide(query);

  self->browse.Version = DNS_QUERY_REQUEST_VERSION1;
  self->browse.QueryName = self->query.c_str();
  self->browse.pBrowseCallback = bare_bonjour_windows__on_browse;
  self->browse.pQueryContext = reinterpret_cast<PVOID>(self->id);

  return bare_bonjour_windows__start(env, self, bare_bonjour_windows__api.browse(&self->browse, &self->cancel));
}

static VOID WINAPI
bare_bonjour_windows__on_resolve(DWORD status, PVOID context, PDNS_SERVICE_INSTANCE instance) {
  bare_bonjour_windows_event_t event{status};

  if (status == ERROR_SUCCESS && instance) {
    event.name = bare_bonjour_windows__to_utf8(instance->pszHostName);
    event.port = instance->wPort;

    char ip[INET6_ADDRSTRLEN];

    if (instance->ip4Address && *instance->ip4Address != 0) {
      uv_inet_ntop(AF_INET, instance->ip4Address, ip, sizeof(ip));

      event.addresses.emplace_back(ip);
    }

    if (instance->ip6Address) {
      const BYTE *bytes = instance->ip6Address->IP6Byte;

      uv_inet_ntop(AF_INET6, bytes, ip, sizeof(ip));

      // A link local address only works together with the interface it's
      // scoped to, which Windows names by its index, as in fe80::1%12.
      if (bytes[0] == 0xfe && (bytes[1] & 0xc0) == 0x80) {
        event.addresses.push_back(std::string(ip) + "%" + std::to_string(instance->dwInterfaceIndex));
      } else {
        event.addresses.emplace_back(ip);
      }
    }

    for (DWORD i = 0; i < instance->dwPropertyCount; i++) {
      std::string key = bare_bonjour_windows__to_utf8(instance->keys[i]);

      if (!key.empty()) event.txt.emplace_back(key, bare_bonjour_windows__to_utf8(instance->values[i]));
    }
  }

  // The instance is ours to free.
  if (instance) bare_bonjour_windows__api.free_instance(instance);

  bare_bonjour_windows__push(context, std::move(event));
}

static js_external_t<bare_bonjour_windows_t>
bare_bonjour_windows_resolve(
  js_env_t *env,
  js_receiver_t,
  js_object_t ctx,
  bare_bonjour_windows__on_resolve_fn on_resolve,
  bare_bonjour_windows__on_error_fn on_error,
  std::string name
) {
  auto self = bare_bonjour_windows__create(env, bare_bonjour_windows_kind_resolve, ctx, on_resolve, on_error);

  if (self == nullptr) return {};

  self->query = bare_bonjour_windows__to_wide(name);

  self->resolve.Version = DNS_QUERY_REQUEST_VERSION1;
  self->resolve.QueryName = self->query.data();
  self->resolve.pResolveCompletionCallback = bare_bonjour_windows__on_resolve;
  self->resolve.pQueryContext = reinterpret_cast<PVOID>(self->id);

  return bare_bonjour_windows__start(env, self, bare_bonjour_windows__api.resolve(&self->resolve, &self->cancel));
}

static void
bare_bonjour_windows_close(js_env_t *env, js_receiver_t, js_external_t<bare_bonjour_windows_t> handle) {
  bare_bonjour_windows_t *self;
  int err = js_get_value(env, handle, self);
  assert(err == 0);

  bare_bonjour_windows__close(self);
}

static js_value_t *
bare_bonjour_windows_exports(js_env_t *env, js_value_t *exports) {
  int err;

#define V(name, fn) \
  err = js_set_property<fn>(env, exports, name); \
  assert(err == 0);

  V("register", bare_bonjour_windows_register)
  V("browse", bare_bonjour_windows_browse)
  V("resolve", bare_bonjour_windows_resolve)
  V("close", bare_bonjour_windows_close)
#undef V

  return exports;
}

BARE_MODULE(bare_bonjour_windows, bare_bonjour_windows_exports)
