// P-256 on AWS-LC's libcrypto. Every function returns 1 when it has done its work, else 0.
#include <openssl/bn.h>
#include <openssl/ec.h>
#include <openssl/ec_key.h>
#include <openssl/ecdh.h>
#include <openssl/ecdsa.h>
#include <openssl/nid.h>
#include <stddef.h>
#include <stdint.h>

static EC_KEY *private_key(const uint8_t *scalar) {
  EC_KEY *key = EC_KEY_new_by_curve_name(NID_X9_62_prime256v1);
  BIGNUM *d = BN_bin2bn(scalar, 32, NULL);
  if (key == NULL || d == NULL || !EC_KEY_set_private_key(key, d)) {
    EC_KEY_free(key);
    key = NULL;
  }
  BN_clear_free(d);
  return key;
}

// NULL unless `bytes` is an uncompressed point on the curve.
static EC_KEY *public_key(const uint8_t *bytes, size_t len) {
  if (len != 65 || bytes[0] != POINT_CONVERSION_UNCOMPRESSED) return NULL;
  EC_KEY *key = EC_KEY_new_by_curve_name(NID_X9_62_prime256v1);
  if (key == NULL) return NULL;
  EC_POINT *point = EC_POINT_new(EC_KEY_get0_group(key));
  if (point == NULL || !EC_POINT_oct2point(EC_KEY_get0_group(key), point, bytes, len, NULL) ||
      !EC_KEY_set_public_key(key, point)) {
    EC_KEY_free(key);
    key = NULL;
  }
  EC_POINT_free(point);
  return key;
}

int aortum_awslc_p256_public(const uint8_t *scalar, uint8_t *out) {
  EC_KEY *key = private_key(scalar);
  if (key == NULL) return 0;
  const EC_GROUP *group = EC_KEY_get0_group(key);
  EC_POINT *point = EC_POINT_new(group);
  int ok = point != NULL &&
           EC_POINT_mul(group, point, EC_KEY_get0_private_key(key), NULL, NULL, NULL) &&
           EC_POINT_point2oct(group, point, POINT_CONVERSION_UNCOMPRESSED, out, 65, NULL) == 65;
  EC_POINT_free(point);
  EC_KEY_free(key);
  return ok;
}

int aortum_awslc_p256_agree(const uint8_t *scalar, const uint8_t *peer, size_t peer_len, uint8_t *out) {
  EC_KEY *theirs = public_key(peer, peer_len);
  if (theirs == NULL) return 0;
  EC_KEY *ours = private_key(scalar);
  int ok = ours != NULL && ECDH_compute_key(out, 32, EC_KEY_get0_public_key(theirs), ours, NULL) == 32;
  EC_KEY_free(ours);
  EC_KEY_free(theirs);
  return ok;
}

// `out` has room for 72 bytes, the longest signature in DER.
int aortum_awslc_p256_sign(const uint8_t *scalar, const uint8_t *digest, uint8_t *out, uint32_t *out_len) {
  EC_KEY *key = private_key(scalar);
  if (key == NULL) return 0;
  unsigned int len = 0;
  int ok = ECDSA_size(key) <= 72 && ECDSA_sign(0, digest, 32, out, &len, key);
  *out_len = len;
  EC_KEY_free(key);
  return ok;
}

int aortum_awslc_p256_verify(const uint8_t *public, size_t public_len, const uint8_t *digest,
                             const uint8_t *signature, size_t signature_len) {
  EC_KEY *key = public_key(public, public_len);
  if (key == NULL) return 0;
  int ok = ECDSA_verify(0, digest, 32, signature, signature_len, key);
  EC_KEY_free(key);
  return ok;
}
