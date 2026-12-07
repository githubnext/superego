// The public key a released Linux app checks its updates' signatures against (update-signature.ts), in minisign's
// format. Its secret key signs each release's AppImages (`pnpm release` on Linux); `pnpm update-key` makes a new pair
// (see docs/releasing.md). Changing it locks out updates signed by the old key: apps built before the change only
// accept the old one.
export const UPDATE_PUBLIC_KEY = `untrusted comment: minisign public key BDA979844548A129
RWQpoUhFhHmpvYugeVh5+VWfRNJQ9t4G1xD/gZW0TgIpVgR9aZoAclpL
`
