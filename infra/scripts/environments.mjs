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

/** The same programs, network and clock, together with the environment they are used for. */
export const inEnvironment = (io, name) => Object.assign(Object.create(io), { env: ENVIRONMENTS[name] });

/** Every name of the API that a release uses. The versions of an environment are a family with the name of its service. */
export const namesOf = ({ service }) => ({
  service,
  family: service,
  template: `${service}-template`,
  executionRole: `${service}-execution`,
  taskRole: `${service}-task`,
  migrateRole: `${service}-migrate`,
});
