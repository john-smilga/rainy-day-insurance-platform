// What differs between the environments. The names come from infra/environments.tf.

export const ENVIRONMENTS = {
  staging: {
    name: "staging",
    site: "https://staging.rainydayplatform.com",
    api: "https://api-staging.rainydayplatform.com",
    service: "rainy-day-api-staging",
    // AWS's Terraform provider adds the ending.
    bucketName: /^rainy-day-web-staging-[0-9a-f]{26}$/,
    bucketOutput: "web_bucket_staging",
  },
  production: {
    name: "production",
    site: "https://rainydayplatform.com",
    api: "https://api.rainydayplatform.com",
    service: "rainy-day-api",
    bucketName: /^rainy-day-insurance-platform-web-[0-9a-f]{26}$/,
    bucketOutput: "web_bucket",
  },
};

/** The environment of a pull request, next to staging. Its API has no address of its own, only the one of the site. */
export function previewOf(number) {
  if (!Number.isInteger(number) || number < 1 || number >= 50_000) throw new Error("That is not the number of a pull request.");
  return { name: `pr-${number}`, site: `https://pr-${number}.preview.rainydayplatform.com`, folder: `pr-${number}/` };
}

/** One of the two environments, or a preview by a name such as pr-25. */
export function environmentOf(name) {
  if (Object.hasOwn(ENVIRONMENTS, name)) return ENVIRONMENTS[name];
  const number = /^pr-([1-9][0-9]{0,4})$/.exec(name)?.[1];
  if (!number) throw new Error("There is no such environment.");
  return previewOf(Number(number));
}

/** The same programs, network and clock, together with the environment they are used for. */
export const inEnvironment = (io, name) => Object.assign(Object.create(io), { env: environmentOf(name) });

/** Every name of the API that a release uses. The versions of an environment are a family with the name of its service. */
export const namesOf = ({ service }) => ({
  service,
  family: service,
  template: `${service}-template`,
  executionRole: `${service}-execution`,
  taskRole: `${service}-task`,
  migrateRole: `${service}-migrate`,
});
