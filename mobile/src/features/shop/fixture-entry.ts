export function allowsShopFixture(development: boolean, setting: string | undefined) {
  return development && setting === "1";
}

export function shopFixtureEnabled() {
  return allowsShopFixture(__DEV__, process.env.EXPO_PUBLIC_SHOP_FIXTURE);
}
