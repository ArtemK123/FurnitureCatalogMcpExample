import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

describe("deploy contract", () => {
  const userData = read("infra/terraform/user-data.sh");
  const deployApp = read("infra/terraform/deploy-app.sh");
  const ciDeploy = read("infra/terraform/ci-deploy.sh");
  const mainTf = read("infra/terraform/main.tf");
  const outputs = read("infra/terraform/outputs.tf");
  const bootstrap = read("infra/bootstrap/main.tf");
  const stage = read(".github/workflows/deploy-stage.yml");
  const prod = read(".github/workflows/deploy-prod.yml");
  const tests = read(".github/workflows/tests.yml");
  const readme = read("README.md");

  it("reads sign-in from SSM and reports the commit the container built", () => {
    assert.match(userData, /tags\/instance\/ExpectedPublicIp/);
    assert.match(userData, /furniture-catalog-deploy/);
    assert.match(deployApp, /ssm get-parameter/);
    assert.match(deployApp, /\/furniture-catalog-mcp\//);
    assert.match(deployApp, /github-client-id/);
    assert.match(deployApp, /github-client-secret/);
    assert.match(deployApp, /jwt-secret/);
    assert.match(deployApp, /GIT_SHA=/);
    assert.match(deployApp, /sign-in parameters present/);
    assert.match(deployApp, /sign-in parameters absent/);
    assert.match(deployApp, /furniture-catalog-postgres/);
    assert.match(deployApp, /DATABASE_URL=/);
    assert.match(ciDeploy, /signInConfigured/);
    assert.match(tests, /GHSA-mrhx-c7xc-m3w5/);
    assert.match(tests, /check-audit\.mjs/);
    assert.doesNotMatch(deployApp, /echo .*(github_secret|GITHUB_CLIENT_SECRET|jwt_secret)/);
    assert.match(readme, /signInConfigured/);
    assert.match(readme, /\/furniture-catalog-mcp\/<stage\|prod>\/github-client-secret/);
    assert.match(outputs, /sign_in_parameter_prefix/);
  });

  it("keeps the hostname and rebuilds the tested commit without replacing the instance for a src change", () => {
    assert.match(mainTf, /resource "aws_eip" "mcp"/);
    assert.match(mainTf, /user_data_replace_on_change\s*=\s*false/);
    assert.match(mainTf, /ExpectedPublicIp\s*=\s*aws_eip\.mcp\.public_ip/);
    assert.match(mainTf, /aws_ebs_volume" "projects"/);
    assert.match(outputs, /aws_eip\.mcp\.public_ip/);
    assert.match(ciDeploy, /furniture-catalog-deploy/);
    assert.match(ciDeploy, /revision/);
    assert.match(stage, /workflow_run/);
    assert.match(stage, /ci-deploy\.sh stage/);
    assert.equal(/^\s*push:/m.test(stage), false);
    assert.match(prod, /ci-deploy\.sh prod/);
    assert.match(prod, /needs: test/);
    assert.match(tests, /push:/);
    assert.match(tests, /main/);
    assert.match(tests, /github\.event_name == 'pull_request'/);
  });

  it("limits instance termination and security-group edits to this project", () => {
    for (const action of [
      "ec2:TerminateInstances",
      "ec2:RunInstances",
      "ec2:AuthorizeSecurityGroupIngress",
      "ec2:DeleteSecurityGroup",
    ]) {
      const index = bootstrap.indexOf(action);
      assert.notEqual(index, -1, action);
      const window = bootstrap.slice(index, index + 700);
      assert.equal(window.includes('Resource = "*"'), false, action);
    }
    assert.match(bootstrap, /aws:ResourceTag\/Project/);
    assert.match(bootstrap, /furniture-catalog-mcp/);
  });
});

function read(relative: string): string {
  return readFileSync(path.join(root, relative), "utf8");
}
