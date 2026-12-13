import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  CfnOutput,
  Duration,
  RemovalPolicy,
  Stack,
  type StackProps
} from "aws-cdk-lib";
import * as apigatewayv2 from "aws-cdk-lib/aws-apigatewayv2";
import * as authorizers from "aws-cdk-lib/aws-apigatewayv2-authorizers";
import * as integrations from "aws-cdk-lib/aws-apigatewayv2-integrations";
import * as cloudfront from "aws-cdk-lib/aws-cloudfront";
import * as cloudfrontOrigins from "aws-cdk-lib/aws-cloudfront-origins";
import * as cognito from "aws-cdk-lib/aws-cognito";
import * as customResources from "aws-cdk-lib/custom-resources";
import * as dynamodb from "aws-cdk-lib/aws-dynamodb";
import * as iam from "aws-cdk-lib/aws-iam";
import * as iot from "aws-cdk-lib/aws-iot";
import * as lambda from "aws-cdk-lib/aws-lambda";
import * as nodejs from "aws-cdk-lib/aws-lambda-nodejs";
import * as s3 from "aws-cdk-lib/aws-s3";
import { Construct } from "constructs";

const dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.join(dirname, "..", "..");
const backendEntry = path.join(dirname, "..", "..", "backend", "src", "index.ts");
const backendLockFile = path.join(dirname, "..", "..", "backend", "package-lock.json");

export class SmartGreenhouseStack extends Stack {
  constructor(scope: Construct, id: string, props?: StackProps) {
    super(scope, id, props);

    const telemetryTable = new dynamodb.Table(this, "TelemetryTable", {
      partitionKey: { name: "deviceId", type: dynamodb.AttributeType.STRING },
      sortKey: { name: "timestamp", type: dynamodb.AttributeType.STRING },
      billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
      encryption: dynamodb.TableEncryption.AWS_MANAGED,
      timeToLiveAttribute: "ttl",
      removalPolicy: RemovalPolicy.DESTROY
    });

    const stateTable = new dynamodb.Table(this, "StateTable", {
      partitionKey: { name: "pk", type: dynamodb.AttributeType.STRING },
      sortKey: { name: "sk", type: dynamodb.AttributeType.STRING },
      billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
      encryption: dynamodb.TableEncryption.AWS_MANAGED,
      removalPolicy: RemovalPolicy.DESTROY
    });

    const iotEndpoint = new customResources.AwsCustomResource(this, "IotDataEndpoint", {
      onCreate: {
        service: "Iot",
        action: "describeEndpoint",
        parameters: { endpointType: "iot:Data-ATS" },
        physicalResourceId: customResources.PhysicalResourceId.of("iot-data-endpoint")
      },
      onUpdate: {
        service: "Iot",
        action: "describeEndpoint",
        parameters: { endpointType: "iot:Data-ATS" },
        physicalResourceId: customResources.PhysicalResourceId.of("iot-data-endpoint")
      },
      policy: customResources.AwsCustomResourcePolicy.fromSdkCalls({
        resources: customResources.AwsCustomResourcePolicy.ANY_RESOURCE
      }),
      installLatestAwsSdk: false
    });

    const commonEnvironment = {
      TELEMETRY_TABLE: telemetryTable.tableName,
      STATE_TABLE: stateTable.tableName,
      IOT_DATA_ENDPOINT: iotEndpoint.getResponseField("endpointAddress")
    };

    const ingestFunction = new nodejs.NodejsFunction(this, "IngestTelemetryFunction", {
      entry: backendEntry,
      projectRoot: repoRoot,
      depsLockFilePath: backendLockFile,
      handler: "ingestTelemetry",
      runtime: lambda.Runtime.NODEJS_22_X,
      timeout: Duration.seconds(20),
      memorySize: 256,
      environment: commonEnvironment,
      bundling: {
        format: nodejs.OutputFormat.ESM,
        target: "node22",
        sourceMap: true
      }
    });

    const statusFunction = new nodejs.NodejsFunction(this, "IngestStatusFunction", {
      entry: backendEntry,
      projectRoot: repoRoot,
      depsLockFilePath: backendLockFile,
      handler: "ingestStatus",
      runtime: lambda.Runtime.NODEJS_22_X,
      timeout: Duration.seconds(10),
      memorySize: 256,
      environment: commonEnvironment,
      bundling: {
        format: nodejs.OutputFormat.ESM,
        target: "node22",
        sourceMap: true
      }
    });

    const apiFunction = new nodejs.NodejsFunction(this, "ApiFunction", {
      entry: backendEntry,
      projectRoot: repoRoot,
      depsLockFilePath: backendLockFile,
      handler: "apiHandler",
      runtime: lambda.Runtime.NODEJS_22_X,
      timeout: Duration.seconds(20),
      memorySize: 256,
      environment: commonEnvironment,
      bundling: {
        format: nodejs.OutputFormat.ESM,
        target: "node22",
        sourceMap: true
      }
    });

    telemetryTable.grantReadWriteData(ingestFunction);
    telemetryTable.grantReadData(apiFunction);
    stateTable.grantReadWriteData(ingestFunction);
    stateTable.grantReadWriteData(statusFunction);
    stateTable.grantReadWriteData(apiFunction);

    apiFunction.addToRolePolicy(
      new iam.PolicyStatement({
        actions: ["iot:Publish"],
        resources: [
          Stack.of(this).formatArn({
            service: "iot",
            resource: "topic",
            resourceName: "greenhouse/*/commands"
          })
        ]
      })
    );

    ingestFunction.addToRolePolicy(
      new iam.PolicyStatement({
        actions: ["cloudwatch:PutMetricData"],
        resources: ["*"],
        conditions: { StringEquals: { "cloudwatch:namespace": "SmartGreenhouse" } }
      })
    );

    const telemetryRule = new iot.CfnTopicRule(this, "TelemetryTopicRule", {
      topicRulePayload: {
        awsIotSqlVersion: "2016-03-23",
        ruleDisabled: false,
        sql: "SELECT * FROM 'greenhouse/+/telemetry'",
        actions: [{ lambda: { functionArn: ingestFunction.functionArn } }],
        errorAction: {
          cloudwatchLogs: {
            logGroupName: "/aws/iot/smart-greenhouse/errors",
            roleArn: new iam.Role(this, "IotRuleErrorLogRole", {
              assumedBy: new iam.ServicePrincipal("iot.amazonaws.com"),
              inlinePolicies: {
                LogPolicy: new iam.PolicyDocument({
                  statements: [
                    new iam.PolicyStatement({
                      actions: ["logs:CreateLogStream", "logs:PutLogEvents"],
                      resources: ["*"]
                    })
                  ]
                })
              }
            }).roleArn
          }
        }
      }
    });

    const statusRule = new iot.CfnTopicRule(this, "StatusTopicRule", {
      topicRulePayload: {
        awsIotSqlVersion: "2016-03-23",
        ruleDisabled: false,
        sql: "SELECT * FROM 'greenhouse/+/status'",
        actions: [{ lambda: { functionArn: statusFunction.functionArn } }]
      }
    });

    ingestFunction.addPermission("AllowIotTelemetryInvoke", {
      principal: new iam.ServicePrincipal("iot.amazonaws.com"),
      sourceArn: telemetryRule.attrArn
    });
    statusFunction.addPermission("AllowIotStatusInvoke", {
      principal: new iam.ServicePrincipal("iot.amazonaws.com"),
      sourceArn: statusRule.attrArn
    });

    const deviceThing = new iot.CfnThing(this, "GreenhouseThing", {
      thingName: "greenhouse-001"
    });

    const devicePolicy = new iot.CfnPolicy(this, "GreenhouseDevicePolicy", {
      policyName: "SmartGreenhouseDevicePolicy",
      policyDocument: {
        Version: "2012-10-17",
        Statement: [
          {
            Effect: "Allow",
            Action: ["iot:Connect"],
            Resource: [
              Stack.of(this).formatArn({
                service: "iot",
                resource: "client",
                resourceName: "greenhouse-*"
              })
            ]
          },
          {
            Effect: "Allow",
            Action: ["iot:Publish"],
            Resource: [
              Stack.of(this).formatArn({
                service: "iot",
                resource: "topic",
                resourceName: "greenhouse/*/telemetry"
              }),
              Stack.of(this).formatArn({
                service: "iot",
                resource: "topic",
                resourceName: "greenhouse/*/status"
              })
            ]
          },
          {
            Effect: "Allow",
            Action: ["iot:Subscribe"],
            Resource: [
              Stack.of(this).formatArn({
                service: "iot",
                resource: "topicfilter",
                resourceName: "greenhouse/*/commands"
              })
            ]
          },
          {
            Effect: "Allow",
            Action: ["iot:Receive"],
            Resource: [
              Stack.of(this).formatArn({
                service: "iot",
                resource: "topic",
                resourceName: "greenhouse/*/commands"
              })
            ]
          }
        ]
      }
    });
    devicePolicy.node.addDependency(deviceThing);

    const userPool = new cognito.UserPool(this, "DashboardUserPool", {
      selfSignUpEnabled: true,
      signInAliases: { email: true },
      autoVerify: { email: true },
      passwordPolicy: {
        minLength: 8,
        requireDigits: true,
        requireLowercase: true,
        requireUppercase: true,
        requireSymbols: false
      },
      removalPolicy: RemovalPolicy.DESTROY
    });

    const userPoolClient = new cognito.UserPoolClient(this, "DashboardUserPoolClient", {
      userPool,
      authFlows: {
        userPassword: true,
        userSrp: true
      },
      preventUserExistenceErrors: true
    });

    const httpApi = new apigatewayv2.HttpApi(this, "GreenhouseApi", {
      corsPreflight: {
        allowHeaders: ["authorization", "content-type"],
        allowMethods: [
          apigatewayv2.CorsHttpMethod.GET,
          apigatewayv2.CorsHttpMethod.POST,
          apigatewayv2.CorsHttpMethod.PUT,
          apigatewayv2.CorsHttpMethod.OPTIONS
        ],
        allowOrigins: ["*"]
      }
    });

    const authorizer = new authorizers.HttpUserPoolAuthorizer("CognitoAuthorizer", userPool, {
      userPoolClients: [userPoolClient]
    });
    const apiIntegration = new integrations.HttpLambdaIntegration("ApiIntegration", apiFunction);

    for (const [method, route] of [
      [apigatewayv2.HttpMethod.GET, "/telemetry"],
      [apigatewayv2.HttpMethod.GET, "/settings"],
      [apigatewayv2.HttpMethod.PUT, "/settings"],
      [apigatewayv2.HttpMethod.GET, "/status"],
      [apigatewayv2.HttpMethod.POST, "/commands"]
    ] as const) {
      httpApi.addRoutes({
        path: route,
        methods: [method],
        integration: apiIntegration,
        authorizer
      });
    }

    const siteBucket = new s3.Bucket(this, "FrontendBucket", {
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      encryption: s3.BucketEncryption.S3_MANAGED,
      removalPolicy: RemovalPolicy.DESTROY,
      autoDeleteObjects: true
    });

    const distribution = new cloudfront.Distribution(this, "FrontendDistribution", {
      defaultBehavior: {
        origin: cloudfrontOrigins.S3BucketOrigin.withOriginAccessControl(siteBucket),
        viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS
      },
      defaultRootObject: "index.html",
      errorResponses: [
        {
          httpStatus: 403,
          responseHttpStatus: 200,
          responsePagePath: "/index.html"
        },
        {
          httpStatus: 404,
          responseHttpStatus: 200,
          responsePagePath: "/index.html"
        }
      ]
    });

    new CfnOutput(this, "ApiBaseUrl", { value: httpApi.url ?? "" });
    new CfnOutput(this, "CognitoUserPoolId", { value: userPool.userPoolId });
    new CfnOutput(this, "CognitoUserPoolClientId", { value: userPoolClient.userPoolClientId });
    new CfnOutput(this, "IotDataEndpointAddress", { value: iotEndpoint.getResponseField("endpointAddress") });
    new CfnOutput(this, "IotPolicyName", { value: devicePolicy.policyName ?? "SmartGreenhouseDevicePolicy" });
    new CfnOutput(this, "FrontendBucketName", { value: siteBucket.bucketName });
    new CfnOutput(this, "FrontendDistributionDomain", { value: distribution.distributionDomainName });
  }
}
