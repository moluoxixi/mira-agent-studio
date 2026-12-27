package io.mira.platform;

import static com.tngtech.archunit.lang.syntax.ArchRuleDefinition.noClasses;
import static com.tngtech.archunit.lang.syntax.ArchRuleDefinition.noMethods;
import static com.tngtech.archunit.library.dependencies.SlicesRuleDefinition.slices;

import com.tngtech.archunit.core.domain.JavaClass;
import com.tngtech.archunit.core.domain.JavaClasses;
import com.tngtech.archunit.core.importer.ClassFileImporter;
import com.tngtech.archunit.core.importer.ImportOption;
import com.tngtech.archunit.library.dependencies.SliceAssignment;
import com.tngtech.archunit.library.dependencies.SliceIdentifier;

import org.junit.jupiter.api.Test;

final class PackageDependenciesTest {
    private static final JavaClasses PRODUCTION =
            new ClassFileImporter()
                    .withImportOption(ImportOption.Predefined.DO_NOT_INCLUDE_TESTS)
                    .importPackages("io.mira.platform");

    @Test
    void productionPackagesAreAcyclic() {
        slices().matching("io.mira.(**)").should().beFreeOfCycles().check(PRODUCTION);
    }

    @Test
    void productionTypesAreAcyclic() {
        var topLevelTypes = new SliceAssignment() {
            @Override
            public SliceIdentifier getIdentifierOf(JavaClass type) {
                while (type.getEnclosingClass().isPresent()) {
                    type = type.getEnclosingClass().orElseThrow();
                }
                return SliceIdentifier.of(type.getName());
            }

            @Override
            public String getDescription() {
                return "top-level production types, including their nested classes";
            }
        };
        slices().assignedFrom(topLevelTypes).should().beFreeOfCycles().check(PRODUCTION);
    }

    @Test
    void storesAndInstallationStepsCannotReachTheWholeDatabase() {
        noClasses()
                .that()
                .haveNameMatching(".*Store(\\$.*)?")
                .or()
                .belongToAnyOf(Db03Config.class, Db03Migrations.class, Db03Witness.class)
                .should()
                .dependOnClassesThat()
                .belongToAnyOf(Database.class)
                .check(PRODUCTION);
        noMethods()
                .that()
                .areDeclaredInClassesThat()
                .haveSimpleNameEndingWith("Store")
                .should()
                .haveRawReturnType(BoundStatements.class)
                .check(PRODUCTION);
    }

    @Test
    void permissionChecksDoNotDependOnTheLoginHandler() {
        noClasses()
                .that()
                .belongToAnyOf(Db03Access.class, Db03Issuer.class)
                .should()
                .dependOnClassesThat()
                .belongToAnyOf(Db03Identity.class)
                .check(PRODUCTION);
        noClasses()
                .that()
                .belongToAnyOf(Db03Issuer.class)
                .should()
                .dependOnClassesThat()
                .belongToAnyOf(Db03Access.class)
                .check(PRODUCTION);
    }
}
