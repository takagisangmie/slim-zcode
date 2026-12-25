/*
 * Windows SEA-safe drop-in build of unsafe-pointer@0.2.0 (MIT License).
 * Resolves all N-API symbols dynamically from GetModuleHandleW(NULL) so the
 * addon has ZERO static PE import on NODE.EXE and works in renamed Node.js SEA
 * binaries (such as slim-zcode.exe) as well as standard node.exe.
 */
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <math.h>
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#include <stdio.h>

typedef struct napi_env__* napi_env;
typedef struct napi_value__* napi_value;
typedef struct napi_callback_info__* napi_callback_info;

typedef enum {
  napi_ok = 0,
  napi_generic_failure = 8
} napi_status;

typedef enum {
  napi_undefined = 0,
  napi_null = 1,
  napi_boolean = 2,
  napi_number = 3,
  napi_string = 4,
  napi_symbol = 5,
  napi_object = 6,
  napi_function = 7,
  napi_external = 8,
  napi_bigint = 9
} napi_valuetype;

typedef enum {
  napi_default = 0
} napi_property_attributes;

typedef int napi_typedarray_type;

typedef napi_value (*napi_callback)(napi_env env, napi_callback_info info);
typedef void (*napi_finalize)(napi_env env, void* finalize_data, void* finalize_hint);

typedef struct {
  const char* utf8name;
  napi_value name;
  napi_callback method;
  napi_callback getter;
  napi_callback setter;
  napi_value value;
  napi_property_attributes attributes;
  void* data;
} napi_property_descriptor;

typedef napi_status (*fn_napi_throw_type_error)(napi_env, const char*, const char*);
typedef napi_status (*fn_napi_throw_range_error)(napi_env, const char*, const char*);
typedef napi_status (*fn_napi_throw_error)(napi_env, const char*, const char*);
typedef napi_status (*fn_napi_get_value_double)(napi_env, napi_value, double*);
typedef napi_status (*fn_napi_typeof)(napi_env, napi_value, napi_valuetype*);
typedef napi_status (*fn_napi_get_value_bigint_uint64)(napi_env, napi_value, uint64_t*, bool*);
typedef napi_status (*fn_napi_create_int64)(napi_env, int64_t, napi_value*);
typedef napi_status (*fn_napi_is_buffer)(napi_env, napi_value, bool*);
typedef napi_status (*fn_napi_get_buffer_info)(napi_env, napi_value, void**, size_t*);
typedef napi_status (*fn_napi_is_typedarray)(napi_env, napi_value, bool*);
typedef napi_status (*fn_napi_get_typedarray_info)(napi_env, napi_value, napi_typedarray_type*, size_t*, void**, napi_value*, size_t*);
typedef napi_status (*fn_napi_is_dataview)(napi_env, napi_value, bool*);
typedef napi_status (*fn_napi_get_dataview_info)(napi_env, napi_value, size_t*, void**, napi_value*, size_t*);
typedef napi_status (*fn_napi_is_arraybuffer)(napi_env, napi_value, bool*);
typedef napi_status (*fn_napi_get_arraybuffer_info)(napi_env, napi_value, void**, size_t*);
typedef napi_status (*fn_napi_get_cb_info)(napi_env, napi_callback_info, size_t*, napi_value*, napi_value*, void**);
typedef napi_status (*fn_napi_create_bigint_uint64)(napi_env, uint64_t, napi_value*);
typedef napi_status (*fn_napi_create_double)(napi_env, double, napi_value*);
typedef napi_status (*fn_napi_create_external_arraybuffer)(napi_env, void*, size_t, napi_finalize, void*, napi_value*);
typedef napi_status (*fn_napi_define_properties)(napi_env, napi_value, size_t, const napi_property_descriptor*);

static fn_napi_throw_type_error p_napi_throw_type_error;
static fn_napi_throw_range_error p_napi_throw_range_error;
static fn_napi_throw_error p_napi_throw_error;
static fn_napi_get_value_double p_napi_get_value_double;
static fn_napi_typeof p_napi_typeof;
static fn_napi_get_value_bigint_uint64 p_napi_get_value_bigint_uint64;
static fn_napi_create_int64 p_napi_create_int64;
static fn_napi_is_buffer p_napi_is_buffer;
static fn_napi_get_buffer_info p_napi_get_buffer_info;
static fn_napi_is_typedarray p_napi_is_typedarray;
static fn_napi_get_typedarray_info p_napi_get_typedarray_info;
static fn_napi_is_dataview p_napi_is_dataview;
static fn_napi_get_dataview_info p_napi_get_dataview_info;
static fn_napi_is_arraybuffer p_napi_is_arraybuffer;
static fn_napi_get_arraybuffer_info p_napi_get_arraybuffer_info;
static fn_napi_get_cb_info p_napi_get_cb_info;
static fn_napi_create_bigint_uint64 p_napi_create_bigint_uint64;
static fn_napi_create_double p_napi_create_double;
static fn_napi_create_external_arraybuffer p_napi_create_external_arraybuffer;
static fn_napi_define_properties p_napi_define_properties;

static bool resolve_napi_symbols(void) {
  HMODULE host = GetModuleHandleW(NULL);
  if (!host) return false;
#define LOAD_SYM(name)                                                       \
  do {                                                                       \
    p_##name = (fn_##name)(void*)GetProcAddress(host, #name);                \
    if (!p_##name) {                                                         \
      HMODULE nd = GetModuleHandleW(L"node.dll");                            \
      if (nd) p_##name = (fn_##name)(void*)GetProcAddress(nd, #name);        \
    }                                                                        \
    if (!p_##name) return false;                                             \
  } while (0)
  LOAD_SYM(napi_throw_type_error);
  LOAD_SYM(napi_throw_range_error);
  LOAD_SYM(napi_throw_error);
  LOAD_SYM(napi_get_value_double);
  LOAD_SYM(napi_typeof);
  LOAD_SYM(napi_get_value_bigint_uint64);
  LOAD_SYM(napi_create_int64);
  LOAD_SYM(napi_is_buffer);
  LOAD_SYM(napi_get_buffer_info);
  LOAD_SYM(napi_is_typedarray);
  LOAD_SYM(napi_get_typedarray_info);
  LOAD_SYM(napi_is_dataview);
  LOAD_SYM(napi_get_dataview_info);
  LOAD_SYM(napi_is_arraybuffer);
  LOAD_SYM(napi_get_arraybuffer_info);
  LOAD_SYM(napi_get_cb_info);
  LOAD_SYM(napi_create_bigint_uint64);
  LOAD_SYM(napi_create_double);
  LOAD_SYM(napi_create_external_arraybuffer);
  LOAD_SYM(napi_define_properties);
#undef LOAD_SYM
  return true;
}

#define MAX_SAFE_INTEGER_AS_DOUBLE 9007199254740991.0
#define MAX_SAFE_INTEGER_AS_UINT64 9007199254740991ULL

static void nop_finalize(napi_env env, void* finalize_data, void* finalize_hint) {
  (void)env;
  (void)finalize_data;
  (void)finalize_hint;
}

static napi_value throw_type_error(napi_env env, const char* code, const char* message) {
  p_napi_throw_type_error(env, code, message);
  return NULL;
}

static napi_value throw_range_error(napi_env env, const char* code, const char* message) {
  p_napi_throw_range_error(env, code, message);
  return NULL;
}

static bool get_size_t_arg(napi_env env, napi_value value, const char* name, size_t* result) {
  double number_value = 0;
  char message[128];
  if (p_napi_get_value_double(env, value, &number_value) != napi_ok) {
    snprintf(message, sizeof(message), "%s must be a number", name);
    throw_type_error(env, "ERR_INVALID_ARG_TYPE", message);
    return false;
  }
  if (!isfinite(number_value) || number_value < 0 || number_value > MAX_SAFE_INTEGER_AS_DOUBLE) {
    snprintf(message, sizeof(message), "%s is out of range", name);
    throw_range_error(env, "ERR_OUT_OF_RANGE", message);
    return false;
  }
  if (floor(number_value) != number_value) {
    snprintf(message, sizeof(message), "%s must be an integer", name);
    throw_range_error(env, "ERR_OUT_OF_RANGE", message);
    return false;
  }
  *result = (size_t)number_value;
  return true;
}

static bool get_optional_size_t_arg(napi_env env, napi_value value, const char* name, size_t* result) {
  napi_valuetype value_type;
  if (p_napi_typeof(env, value, &value_type) != napi_ok) {
    p_napi_throw_error(env, NULL, "Failed to inspect argument type");
    return false;
  }
  if (value_type == napi_undefined) {
    *result = 0;
    return true;
  }
  return get_size_t_arg(env, value, name, result);
}

static bool get_max_byte_count_arg(napi_env env, napi_value value, const char* name, int64_t* result) {
  double number_value = 0;
  char message[160];
  if (p_napi_get_value_double(env, value, &number_value) != napi_ok) {
    snprintf(message, sizeof(message), "%s must be a number", name);
    throw_type_error(env, "ERR_INVALID_ARG_TYPE", message);
    return false;
  }
  if (!isfinite(number_value) || number_value < -1 || number_value > MAX_SAFE_INTEGER_AS_DOUBLE) {
    snprintf(message, sizeof(message), "%s must be -1 or a non-negative safe integer", name);
    throw_range_error(env, "ERR_OUT_OF_RANGE", message);
    return false;
  }
  if (floor(number_value) != number_value) {
    snprintf(message, sizeof(message), "%s must be an integer", name);
    throw_range_error(env, "ERR_OUT_OF_RANGE", message);
    return false;
  }
  *result = (int64_t)number_value;
  return true;
}

static bool get_pointer_number_arg(napi_env env, napi_value value, const char* name, uint64_t* result) {
  double number_value = 0;
  char message[160];
  if (p_napi_get_value_double(env, value, &number_value) != napi_ok) {
    snprintf(message, sizeof(message), "%s must be a number", name);
    throw_type_error(env, "ERR_INVALID_ARG_TYPE", message);
    return false;
  }
  if (!isfinite(number_value) || number_value < 0 || number_value > MAX_SAFE_INTEGER_AS_DOUBLE) {
    snprintf(message, sizeof(message), "%s must be a non-negative safe integer", name);
    throw_range_error(env, "ERR_OUT_OF_RANGE", message);
    return false;
  }
  if (floor(number_value) != number_value) {
    snprintf(message, sizeof(message), "%s must be an integer", name);
    throw_range_error(env, "ERR_OUT_OF_RANGE", message);
    return false;
  }
  *result = (uint64_t)number_value;
  return true;
}

static bool get_pointer_bigint_arg(napi_env env, napi_value value, const char* name, uint64_t* result) {
  bool lossless = false;
  char message[128];
  if (p_napi_get_value_bigint_uint64(env, value, result, &lossless) != napi_ok) {
    snprintf(message, sizeof(message), "%s must be a bigint", name);
    throw_type_error(env, "ERR_INVALID_ARG_TYPE", message);
    return false;
  }
  if (!lossless) {
    snprintf(message, sizeof(message), "%s bigint is out of range", name);
    throw_range_error(env, "ERR_OUT_OF_RANGE", message);
    return false;
  }
  return true;
}

static bool get_pointer_arg(napi_env env, napi_value value, const char* name, uint64_t* result) {
  napi_valuetype value_type;
  char message[128];
  if (p_napi_typeof(env, value, &value_type) != napi_ok) {
    p_napi_throw_error(env, NULL, "Failed to inspect argument type");
    return false;
  }
  if (value_type == napi_number) return get_pointer_number_arg(env, value, name, result);
  if (value_type == napi_bigint) return get_pointer_bigint_arg(env, value, name, result);
  snprintf(message, sizeof(message), "%s must be a number or bigint", name);
  throw_type_error(env, "ERR_INVALID_ARG_TYPE", message);
  return false;
}

static bool create_int64_result(napi_env env, int64_t value, napi_value* result) {
  if (p_napi_create_int64(env, value, result) != napi_ok) {
    p_napi_throw_error(env, NULL, "Failed to create integer result");
    return false;
  }
  return true;
}

static bool get_buffer_data(napi_env env, napi_value value, uint8_t** data) {
  bool is_buffer = false;
  if (p_napi_is_buffer(env, value, &is_buffer) != napi_ok) {
    p_napi_throw_error(env, NULL, "Failed to inspect Buffer argument");
    return false;
  }
  if (is_buffer) {
    size_t byte_length = 0;
    if (p_napi_get_buffer_info(env, value, (void**)data, &byte_length) != napi_ok) {
      p_napi_throw_error(env, NULL, "Failed to read Buffer argument");
      return false;
    }
    return true;
  }

  bool is_typed_array = false;
  if (p_napi_is_typedarray(env, value, &is_typed_array) != napi_ok) {
    p_napi_throw_error(env, NULL, "Failed to inspect TypedArray argument");
    return false;
  }
  if (is_typed_array) {
    napi_typedarray_type array_type;
    size_t element_length = 0;
    napi_value array_buffer;
    size_t byte_offset = 0;
    if (p_napi_get_typedarray_info(env, value, &array_type, &element_length, (void**)data, &array_buffer, &byte_offset) != napi_ok) {
      p_napi_throw_error(env, NULL, "Failed to read TypedArray argument");
      return false;
    }
    return true;
  }

  bool is_dataview = false;
  if (p_napi_is_dataview(env, value, &is_dataview) != napi_ok) {
    p_napi_throw_error(env, NULL, "Failed to inspect DataView argument");
    return false;
  }
  if (is_dataview) {
    size_t byte_length = 0;
    napi_value array_buffer;
    size_t byte_offset = 0;
    if (p_napi_get_dataview_info(env, value, &byte_length, (void**)data, &array_buffer, &byte_offset) != napi_ok) {
      p_napi_throw_error(env, NULL, "Failed to read DataView argument");
      return false;
    }
    return true;
  }

  bool is_array_buffer = false;
  if (p_napi_is_arraybuffer(env, value, &is_array_buffer) != napi_ok) {
    p_napi_throw_error(env, NULL, "Failed to inspect ArrayBuffer argument");
    return false;
  }
  if (is_array_buffer) {
    size_t byte_length = 0;
    if (p_napi_get_arraybuffer_info(env, value, (void**)data, &byte_length) != napi_ok) {
      p_napi_throw_error(env, NULL, "Failed to read ArrayBuffer argument");
      return false;
    }
    return true;
  }

  throw_type_error(env, "ERR_INVALID_ARG_TYPE", "buf must be an ArrayBuffer or ArrayBufferView");
  return false;
}

static napi_value unsafe_pointer_common(napi_env env, napi_callback_info info, bool as_bigint) {
  size_t argc = 1;
  napi_value argv[1];
  napi_value result;
  uint8_t* data = NULL;
  uint64_t pointer = 0;

  if (p_napi_get_cb_info(env, info, &argc, argv, NULL, NULL) != napi_ok) {
    p_napi_throw_error(env, NULL, "Failed to read arguments");
    return NULL;
  }
  if (argc < 1) return throw_type_error(env, "ERR_MISSING_ARGS", "buf is required");
  if (!get_buffer_data(env, argv[0], &data)) return NULL;

  pointer = (uint64_t)(uintptr_t)data;
  if (as_bigint) {
    if (p_napi_create_bigint_uint64(env, pointer, &result) != napi_ok) {
      p_napi_throw_error(env, NULL, "Failed to create pointer result");
      return NULL;
    }
  } else if (p_napi_create_double(env, (double)pointer, &result) != napi_ok) {
    p_napi_throw_error(env, NULL, "Failed to create pointer result");
    return NULL;
  }
  return result;
}

static napi_value unsafePointerOf(napi_env env, napi_callback_info info) {
  return unsafe_pointer_common(env, info, false);
}

static napi_value unsafeBigIntPointerOf(napi_env env, napi_callback_info info) {
  return unsafe_pointer_common(env, info, true);
}

static napi_value unsafeArrayBufferAt(napi_env env, napi_callback_info info) {
  size_t argc = 3;
  napi_value argv[3];
  uint64_t pointer = 0;
  size_t offset = 0;
  size_t byte_length = 0;
  napi_value result;

  if (p_napi_get_cb_info(env, info, &argc, argv, NULL, NULL) != napi_ok) {
    p_napi_throw_error(env, NULL, "Failed to read arguments");
    return NULL;
  }
  if (argc < 3) return throw_type_error(env, "ERR_MISSING_ARGS", "ptr, offset, and byteLength are required");
  if (!get_pointer_arg(env, argv[0], "ptr", &pointer)) return NULL;
  if (!get_optional_size_t_arg(env, argv[1], "offset", &offset)) return NULL;
  if (!get_size_t_arg(env, argv[2], "byteLength", &byte_length)) return NULL;
  if ((uint64_t)offset > UINT64_MAX - pointer) {
    return throw_range_error(env, "ERR_OUT_OF_RANGE", "ptr + offset is out of range");
  }
  if (p_napi_create_external_arraybuffer(
        env,
        (uint8_t*)(uintptr_t)(pointer + (uint64_t)offset),
        byte_length,
        nop_finalize,
        NULL,
        &result
      ) != napi_ok) {
    p_napi_throw_error(env, NULL, "Failed to create external ArrayBuffer");
    return NULL;
  }
  return result;
}

static napi_value unsafeCountNonNullBytes(napi_env env, napi_callback_info info) {
  size_t argc = 2;
  napi_value argv[2];
  uint64_t pointer = 0;
  int64_t max_bytes = 0;
  napi_value result;
  const uint8_t* data = NULL;

  if (p_napi_get_cb_info(env, info, &argc, argv, NULL, NULL) != napi_ok) {
    p_napi_throw_error(env, NULL, "Failed to read arguments");
    return NULL;
  }
  if (argc < 2) return throw_type_error(env, "ERR_MISSING_ARGS", "ptr and maxBytes are required");
  if (!get_pointer_arg(env, argv[0], "ptr", &pointer)) return NULL;
  if (!get_max_byte_count_arg(env, argv[1], "maxBytes", &max_bytes)) return NULL;
  if (max_bytes == 0) {
    if (!create_int64_result(env, -1, &result)) return NULL;
    return result;
  }
  data = (const uint8_t*)(uintptr_t)pointer;
  if (max_bytes < 0) {
    uint64_t count = 0;
    while (data[count] != 0) {
      if (count == MAX_SAFE_INTEGER_AS_UINT64) {
        return throw_range_error(env, "ERR_OUT_OF_RANGE", "count exceeds number range");
      }
      count++;
    }
    if (!create_int64_result(env, (int64_t)count, &result)) return NULL;
    return result;
  }
  for (int64_t count = 0; count < max_bytes; count++) {
    if (data[count] == 0) {
      if (!create_int64_result(env, count, &result)) return NULL;
      return result;
    }
  }
  if (!create_int64_result(env, -1, &result)) return NULL;
  return result;
}

#include "windows-vt-output.h"

__declspec(dllexport) napi_value napi_register_module_v1(napi_env env, napi_value exports) {
  if (!resolve_napi_symbols()) return NULL;
  napi_property_descriptor descriptors[] = {
    { "startConsoleOutput", NULL, startConsoleOutput, NULL, NULL, NULL, napi_default, NULL },
    { "stopConsoleOutput", NULL, stopConsoleOutput, NULL, NULL, NULL, napi_default, NULL },
    { "unsafePointerOf", NULL, unsafePointerOf, NULL, NULL, NULL, napi_default, NULL },
    { "unsafeBigIntPointerOf", NULL, unsafeBigIntPointerOf, NULL, NULL, NULL, napi_default, NULL },
    { "unsafeArrayBufferAt", NULL, unsafeArrayBufferAt, NULL, NULL, NULL, napi_default, NULL },
    { "unsafeCountNonNullBytes", NULL, unsafeCountNonNullBytes, NULL, NULL, NULL, napi_default, NULL },
  };
  if (p_napi_define_properties(env, exports, sizeof(descriptors) / sizeof(descriptors[0]), descriptors) != napi_ok) {
    p_napi_throw_error(env, NULL, "Failed to define exports");
    return NULL;
  }
  return exports;
}
